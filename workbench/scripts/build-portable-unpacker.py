"""Wrap a verified, fixed application package with its locked offline Node extractor."""
import argparse
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parents[2]
SAFE_PACKAGE = re.compile(r'^(?:@[a-z0-9._-]+/)?[a-z0-9._-]+$', re.I)
CMD = ('@echo off\r\nchcp 65001 >nul\r\n'
       '"%~dp0解压器\\node.exe" "%~dp0解压器\\portable-unpack.mjs"\r\n'
       'set "UNPACK_EXIT=%ERRORLEVEL%"\r\npause\r\nexit /b %UNPACK_EXIT%\r\n').encode('utf-8')
README = ('请先将本压缩包完整解压到可写目录，保持文件结构。\r\n'
          '双击“解压程序.cmd”，等待校验与解压完成。\r\n'
          '进入新建的“测试工作台 程序”，双击“安装.cmd”，然后双击“启动.cmd”。\r\n'
          '目标目录已经存在时程序会停止，不会覆盖原文件。需要 Windows 10/11 x64。\r\n'
          '解压和安装不要求联网；模型功能需要使用者自行配置密钥和网络。\r\n').encode('utf-8-sig')


def sha_file(file):
    digest = hashlib.sha256()
    with Path(file).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def locked_modules(archive):
    lock = json.loads(archive.read('workbench/package-lock.json'))['packages']
    pending, found = ['node_modules/unzipper'], set()
    while pending:
        parent = pending.pop()
        if parent in found:
            continue
        item = lock.get(parent)
        if not item or item.get('link') or not item.get('integrity'):
            raise ValueError('UNPACK_BUILD_DEPENDENCY_NOT_LOCKED')
        package = json.loads(archive.read('workbench/' + parent + '/package.json'))
        if package.get('version') != item.get('version'):
            raise ValueError('UNPACK_BUILD_DEPENDENCY_MISMATCH')
        found.add(parent)
        dependencies = {**item.get('dependencies', {}), **item.get('optionalDependencies', {})}
        for dependency in dependencies:
            if not SAFE_PACKAGE.fullmatch(dependency):
                raise ValueError('UNPACK_BUILD_DEPENDENCY_NAME_INVALID')
            directory = parent
            while True:
                candidate = posixpath.join(directory, 'node_modules', dependency) if directory else 'node_modules/' + dependency
                if candidate in lock:
                    pending.append(candidate)
                    break
                if not directory:
                    if dependency in item.get('optionalDependencies', {}):
                        break
                    raise ValueError('UNPACK_BUILD_DEPENDENCY_MISSING')
                directory = posixpath.dirname(directory)
    return found


def build(payload, output, node):
    payload, output, node = Path(payload).resolve(), Path(output).resolve(), Path(node).resolve()
    if output.exists() or payload == output or not payload.is_file() or not node.is_file():
        raise ValueError('UNPACK_BUILD_INPUT_OR_OUTPUT_INVALID')
    print('正在校验固定程序压缩包，请稍候……', flush=True)
    # Reject Windows aliases, unsafe entries and expansion bombs before either
    # verification decompresses content or the outer ZIP can be created.
    preflight = ("import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';"
                 "const u=pathToFileURL(process.argv[2]);const m=await import(u.href);"
                 "const unzipper=createRequire(u)('unzipper');const d=await unzipper.Open.file(process.argv[3]);"
                 "m.validateExtractionEntries(d.files);process.stdout.write('UNPACK_PREFLIGHT_OK');")
    check = subprocess.run([str(node), '--input-type=module', '-e', preflight, 'unpack-preflight',
                            str(ROOT / 'workbench/scripts/portable-unpack.mjs'), str(payload)],
                           capture_output=True, text=True, encoding='utf-8', timeout=120,
                           creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if check.returncode or check.stdout != 'UNPACK_PREFLIGHT_OK':
        raise ValueError('UNPACK_BUILD_UNSAFE_ARCHIVE')
    result = subprocess.run([str(node), str(ROOT / 'workbench/scripts/verify-portable-archive.mjs'), str(payload)],
                            capture_output=True, text=True, encoding='utf-8', timeout=1200,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if result.returncode:
        raise ValueError('UNPACK_BUILD_ARCHIVE_VERIFY_FAILED')
    receipt = json.loads(result.stdout)
    if receipt.get('status') != 'PORTABLE_ARCHIVE_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE':
        raise ValueError('UNPACK_BUILD_ARCHIVE_VERIFY_FAILED')
    archive_sha = sha_file(payload)
    with ZipFile(payload) as inner:
        manifest_sha = hashlib.sha256(inner.read('portable-manifest.json')).hexdigest()
        if manifest_sha != receipt.get('manifest_sha256'):
            raise ValueError('UNPACK_BUILD_ARCHIVE_CHANGED')
        modules = locked_modules(inner)
        modules_by_length = sorted(modules, key=len, reverse=True)
        names = inner.namelist()
        if len(names) != len(set(names)):
            raise ValueError('UNPACK_BUILD_DUPLICATE')
        print(f'正在打包解压工具及 {len(modules)} 组锁定依赖……', flush=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        with ZipFile(output, 'x', compression=ZIP_DEFLATED, allowZip64=True) as outer:
            outer.writestr('解压程序.cmd', CMD)
            outer.writestr('使用说明.txt', README)
            outer.writestr('解压器/config.json', json.dumps({'archive_sha256': archive_sha, 'manifest_sha256': manifest_sha}, ensure_ascii=False).encode())
            outer.writestr('解压器/portable-unpack.mjs', (ROOT / 'workbench/scripts/portable-unpack.mjs').read_bytes())
            outer.writestr('解压器/verify-portable-archive.mjs', (ROOT / 'workbench/scripts/verify-portable-archive.mjs').read_bytes())
            outer.writestr('解压器/node.exe', inner.read('runtime/node/node.exe'))
            outer.writestr('解压器/NODE-LICENSE', inner.read('runtime/node/LICENSE'))
            for name in names:
                prefix = 'workbench/'
                if not name.startswith(prefix):
                    continue
                relative = name[len(prefix):]
                for module in modules_by_length:
                    if relative.startswith(module + '/'):
                        subpath = relative[len(module) + 1:]
                        if subpath.startswith('node_modules/') or '/node_modules/' in subpath:
                            continue
                        # Copy exact, verified package bytes, including upstream licenses.
                        outer.writestr('解压器/' + relative, inner.read(name))
                        break
            member = ZipInfo('程序包.zip')
            member.compress_type = ZIP_STORED  # It is already compressed.
            with outer.open(member, 'w', force_zip64=True) as sink, payload.open('rb') as source:
                shutil.copyfileobj(source, sink, 1024 * 1024)
    if sha_file(payload) != archive_sha:
        raise ValueError('UNPACK_BUILD_ARCHIVE_CHANGED')
    print(json.dumps({'status': 'UNPACKER_CANDIDATE_BUILT_NOT_PRODUCT_ACCEPTANCE', 'archive_sha256': archive_sha,
                      'manifest_sha256': manifest_sha, 'output': str(output), 'bytes': output.stat().st_size}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--payload', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--node', required=True, type=Path)
    args = parser.parse_args()
    build(args.payload, args.output, args.node)
