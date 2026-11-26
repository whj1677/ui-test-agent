"""Create a self-contained synthetic payload; no service or user documents."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('portable_unpack_builder', ROOT / 'workbench/scripts/build-portable-unpacker.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
required = ['runtime/node/node.exe', 'runtime/node/LICENSE', 'workbench/server/index.mjs',
            'workbench/server/licensing/deployment-policy.mjs', 'runtime/python/python.exe',
            'runtime/python/python314.dll', 'runtime/python/python3.dll', 'runtime/python/python314.zip',
            'runtime/python/python314._pth', 'runtime/python/LICENSE.txt', 'runtime/python/pyexpat.pyd',
            'runtime/python/_elementtree.pyd', 'runtime/python/vcruntime140.dll', 'runtime/python/vcruntime140_1.dll',
            'workbench/server/requirements/python-docx-reader.py', 'workbench/server/requirements/python-docx-reader.mjs',
            'runtime/python/wheels/openpyxl-3.1.5-py2.py3-none-any.whl', 'runtime/python/wheels/et_xmlfile-2.0.0-py3-none-any.whl',
            'runtime/python/wheels/defusedxml-0.7.1-py2.py3-none-any.whl', 'workbench/server/requirements/python-xlsx-reader.py',
            'workbench/server/requirements/python-xlsx-reader.mjs']
required.extend(['workbench/server/requirements/local-python-reader.mjs',
                 'workbench/server/requirements/local-python-reader.exe',
                 'workbench/server/requirements/local-python-reader.build.json',
                 'workbench/server/requirements/python-local-snapshot.py',
                 'workbench/server/workbench-window.mjs', 'workbench/web-v2/premium-workbench.css',
                 'workbench/web-v2/local-document.js'])


def build(output, node):
    output = Path(output).resolve()
    if output.exists() or not output.parent.is_dir():
        raise ValueError('fixture requires an existing test-owned parent and a new output')
    lock_file = ROOT / 'workbench/package-lock.json'
    lock = json.loads(lock_file.read_text(encoding='utf-8'))['packages']
    index = output.parent / 'fixture-module-index.zip'
    if index.exists():
        raise ValueError('fixture index already exists')
    with ZipFile(index, 'x') as temporary:
        temporary.writestr('workbench/package-lock.json', lock_file.read_bytes())
        for package in lock:
            file = ROOT / 'workbench' / package / 'package.json'
            if package.startswith('node_modules/') and file.is_file() and not file.is_symlink():
                temporary.writestr('workbench/' + package + '/package.json', file.read_bytes())
    with ZipFile(index) as temporary:
        modules = builder.locked_modules(temporary)
    content = {name: ('synthetic fixture: ' + name).encode() for name in required}
    content['runtime/node/node.exe'] = Path(node).read_bytes()
    content['workbench/scripts/verify-portable.mjs'] = (ROOT / 'workbench/scripts/verify-portable.mjs').read_bytes()
    content['workbench/package-lock.json'] = lock_file.read_bytes()
    for module in modules:
        root = ROOT / 'workbench' / module
        for directory, folders, files in os.walk(root, followlinks=False):
            folders[:] = [name for name in folders if name != 'node_modules' and not (Path(directory) / name).is_symlink()]
            for name in files:
                file = Path(directory) / name
                if file.is_symlink():
                    raise ValueError('synthetic fixture encountered a dependency symlink')
                relative = file.relative_to(ROOT / 'workbench').as_posix()
                content['workbench/' + relative] = file.read_bytes()
    records = [{'path': name, 'bytes': len(value), 'sha256': hashlib.sha256(value).hexdigest()} for name, value in sorted(content.items())]
    manifest = {'schema': 'workbench/portable-package-v1', 'platform': 'win32-x64', 'files': records}
    with ZipFile(output, 'x', compression=ZIP_DEFLATED, allowZip64=True) as archive:
        for name, value in sorted(content.items()):
            archive.writestr(name, value)
        archive.writestr('portable-manifest.json', json.dumps(manifest, ensure_ascii=False).encode())
    print(json.dumps({'fixture': str(output), 'modules': len(modules), 'files': len(records)}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--node', type=Path, required=True)
    args = parser.parse_args()
    build(args.output, args.node)
