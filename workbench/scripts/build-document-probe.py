"""Build the standalone offline DOCX/XLSX diagnostic, without the workbench."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('portable_inputs', Path(__file__).with_name('package-portable.py'))
INPUTS = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(INPUTS)
VERSION = '0.1.0'
EXE = '文档读取验证.exe'
sha = lambda value: hashlib.sha256(value).hexdigest()

NOTICE = '''加密文档读取验证工具 0.1.0（Windows 10/11 x64）

1. 右键完整解压此 ZIP，不要直接在压缩包内运行。
2. 双击“文档读取验证.exe”，选择自己的 .docx / .xlsx 文件，点击开始。
3. 界面会显示阶段与等待时间。Word 的 Office 读取单步最多 90 秒，Python 单步最多 30 秒；可取消并等待清理完成。
4. 测试完成或失败后，点击“另存诊断 ZIP”，保存到桌面或自己能找到的文件夹，只把该 ZIP 发回。另存成功后可点击“打开保存位置”。

程序自带 Python，不需要 Node、浏览器或模型密钥；需要 Windows 自带的 .NET Framework 4.8。
标准 DOCX/XLSX 由 Python 读取；企业保护文档的可读视图取决于该电脑当前用户权限。Word 可尝试本机 Word/WPS 的只读 COM 接口，默认另测 WPS。
只接受当前支持的 DOCX/XLSX（每份最多 10MiB、一次最多 10份）。旧 DOC/XLS、未知打开密码、图片/批注等不在本次读取验收范围。
日志包含字节摘要、读取数量、安装/注册提示、阶段、错误码、耗时、超时与清理结果，不保存文档正文、原文件名或完整路径，不自动上传。
不修改源文档、Office 安全设置或已打开的文档；只清理本次独立创建的临时副本和已确认归属的读取进程。
报告保存在当前用户本地应用数据目录，程序目录不可写也可运行；失败阶段和已采集结果仍会保留。
此工具验证本机独立读取能力，不代表测试 Agent 宿主或全部功能已通过；请以客户机回传报告为准。
'''


def build(args):
    if os.name != 'nt':
        raise ValueError('PROBE_WINDOWS_BUILD_REQUIRED')
    stage, output = args.stage.resolve(), args.output.resolve()
    if stage.exists() or output.exists() or stage == ROOT or stage in ROOT.parents or output.is_relative_to(stage):
        raise ValueError('PROBE_NEW_STAGE_AND_OUTPUT_REQUIRED')
    python_files = INPUTS.read_python_embed(args.python_embed)
    content = {'runtime/python/' + name: data for name, data in python_files.items()}
    content.update({'runtime/python/wheels/' + name: data for name, data in INPUTS.read_xlsx_wheels(ROOT).items()})
    for name in ('python-docx-reader.py', 'python-xlsx-reader.py', 'office-word-reader.exe', 'office-word-reader.build.json'):
        relative = 'workbench/server/requirements/' + name
        content[relative] = INPUTS.read_regular(ROOT / relative, ROOT)
    worker = json.loads(content['workbench/server/requirements/office-word-reader.build.json'])
    if worker['bytes'] != len(content['workbench/server/requirements/office-word-reader.exe']) or worker['sha256'] != sha(content['workbench/server/requirements/office-word-reader.exe']):
        raise ValueError('PROBE_OFFICE_WORKER_INTEGRITY_FAILED')
    stage.mkdir(parents=True)
    print('正在编译独立图形入口并准备离线读取组件。', flush=True)
    source = ROOT / 'workbench/tools/document-read-probe'
    compiler = Path(os.environ['SystemRoot']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    command = [str(compiler), '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
               '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
               '/reference:System.Web.Extensions.dll', '/reference:Microsoft.CSharp.dll',
               '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
               '/out:' + str(stage / EXE), str(source / 'ProbeApp.cs'), str(source / 'ProbeEngine.cs')]
    result = subprocess.run(command, capture_output=True, timeout=40)
    if result.returncode:
        raise ValueError('PROBE_COMPILE_FAILED:' + result.stdout.decode('utf-8', errors='replace')[:3000])
    content[EXE] = (stage / EXE).read_bytes()
    content['使用说明.txt'] = ('\ufeff' + NOTICE.replace('\n', '\r\n')).encode('utf-8')
    for name, data in content.items():
        file = stage / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
    INPUTS.verify_python_runtime(stage)
    manifest = dict(schema='document-read-probe/package-v1', version=VERSION, platform='win32-x64',
                    entry=EXE, includes_user_documents=False, network_required=False,
                    files=[dict(path=name, bytes=len(data), sha256=sha(data)) for name, data in sorted(content.items())])
    content['probe-manifest.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    (stage / 'probe-manifest.json').write_bytes(content['probe-manifest.json'])
    output.parent.mkdir(parents=True, exist_ok=True)
    print('正在生成可直接发送给客户的诊断工具 ZIP。', flush=True)
    # Serialize the pinned in-memory byte snapshot, independent of loose file views.
    with ZipFile(output, 'x', compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for name, data in sorted(content.items()):
            item = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            item.compress_type = ZIP_DEFLATED
            item.external_attr = 0o100644 << 16
            archive.writestr(item, data)
    with ZipFile(output) as archive:
        if set(archive.namelist()) != set(content):
            raise ValueError('PROBE_ARCHIVE_FILE_SET_INVALID')
        for name, data in content.items():
            if archive.read(name) != data:
                raise ValueError('PROBE_ARCHIVE_BYTES_INVALID')
    return dict(status='BUILT_NOT_CUSTOMER_ACCEPTANCE', version=VERSION, files=len(content),
                archive=str(output), archive_bytes=output.stat().st_size, archive_sha256=sha(output.read_bytes()),
                stage=str(stage), source_sha256={name:sha((source / name).read_bytes()) for name in ('ProbeApp.cs', 'ProbeEngine.cs')},
                office_worker_sha256=worker['sha256'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--python-embed', type=Path, required=True)
    print(json.dumps(build(parser.parse_args()), ensure_ascii=False, indent=2))
