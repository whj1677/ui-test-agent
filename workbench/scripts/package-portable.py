"""Build a fresh Windows x64 portable candidate from explicit runtime inputs.

No network, npm install, copied user profile, service startup, license issuing or
existing-directory deletion. Repeated equal inputs produce equal ZIP bytes.
"""
import argparse
import hashlib
import io
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('source_package', Path(__file__).with_name('package-candidate.py'))
SOURCE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SOURCE)
POLICY = 'workbench/server/licensing/deployment-policy.mjs'
MANIFEST = 'portable-manifest.json'
RELEASE = 'workbench/release.json'
RUNTIME_COMPAT = 'ui-test-agent-win-x64-v1'
PYTHON_VERSION = '3.14.10'
PYTHON_ARCHIVE_SHA256 = '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'
# Full Windows builds check 57,000+ files and every parent path. A managed
# filesystem can take more than five minutes for this read-only pass.
VERIFY_TIMEOUT_SECONDS = 1200
XLSX_WHEELS = {
    'openpyxl-3.1.5-py2.py3-none-any.whl': '5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2',
    'et_xmlfile-2.0.0-py3-none-any.whl': '7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa',
    'defusedxml-0.7.1-py2.py3-none-any.whl': 'a352e7e428770286cc899e2542b6cdaedb2b4953ff269a210103ec58f6198a61',
}
LOCAL_COMPONENT_FILES = ('package.json', 'index.mjs', 'hardware.mjs', 'bin/DeviceLicense.dll', 'bin/DeviceLicense.Bridge.exe', 'bin/build-manifest.json')
OFFICE_ENGINE_PACKAGE = 'node_modules/@deepseek-ai/libreoffice-kit-win32-x64'
OFFICE_ENGINE_OMISSIONS = (
    'harness-probe/' + OFFICE_ENGINE_PACKAGE,
    'workbench/native/' + OFFICE_ENGINE_PACKAGE,
)
OFFICE_ENGINE_VERSIONS = {'harness-probe': '0.0.1', 'workbench/native': '0.1.5'}
OFFICE_TRIAL_NOTICE = ('本包为无 LibreOffice 引擎试验版。\r\n'
    '普通 DOCX 和 XLSX 资料由包内 Python 读取；受保护文件是否可读取决于本机访问权限。\r\n'
    'Office 文档转 PDF、渲染预览和部分 Office 编辑、导出技能不可用，不代表已由 Python 替代。\r\n'
    '本机现有 Microsoft Office、WPS 及原有受控后备读取不受本包更改。\r\n')
FORBIDDEN_PARTS = {'.git', '.local', '.npmrc', '.yarnrc', '.pnpm-store', '.env', '.DS_Store'}
PRIVATE_KEY_BLOCK = re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{64,}')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def classify_layer(name):
    path = name.replace('\\', '/').casefold()
    if (path.startswith(('runtime/', 'workbench/vendor/', 'vendor/'))
            or 'node_modules' in path.split('/')
            or path.endswith(('.exe', '.dll', '.node', '.pyd', '.whl', '.build.json'))):
        return 'runtime'
    return 'app'


def file_record(name, data):
    return {'path': name, 'bytes': len(data), 'sha256': digest(data), 'layer': classify_layer(name)}


def compute_runtime_hash(records):
    files = [{key: item[key] for key in ('path', 'bytes', 'sha256')}
             for item in sorted(records, key=lambda item: item['path']) if item['layer'] == 'runtime']
    payload = {'platform': 'win32-x64', 'runtime_compat': RUNTIME_COMPAT, 'files': files}
    return digest(json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8'))


def prepare_release(content, runtime_hash, version=None, build_number=None):
    release = json.loads(content[RELEASE])
    if version is not None:
        release['version'] = version
    release.update(build_number=release.get('build_number', 0) if build_number is None else build_number,
                   runtime_compat=RUNTIME_COMPAT, runtime_hash=runtime_hash)
    content[RELEASE] = json_bytes(release)
    return release


def write_app_layer(stage, output, manifest, updater_exe=None):
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'x') as archive:
        def add(name, data):
            info = ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)

        for entry in manifest['files']:
            if entry['layer'] == 'app':
                name = entry['path']
                data = (stage / name).read_bytes()
                if len(data) != entry['bytes'] or digest(data) != entry['sha256']:
                    raise ValueError('PORTABLE_FILE_CHANGED:' + name)
                add(name, data)
        add(MANIFEST, (stage / MANIFEST).read_bytes())
        if updater_exe:
            data = updater_exe.read_bytes()
            add('updater/WorkbenchUpdater.exe', data)
            add('updater/updater.json', json_bytes({'sha256': digest(data)}))


def add_office_trial_notice(content):
    # Modify only the candidate's in-memory copies, never the source documents.
    content['使用前请读-无Office引擎试验说明.txt'] = ('\ufeff' + OFFICE_TRIAL_NOTICE).encode('utf-8')
    content['试用说明.md'] = content['试用说明.md'].rstrip() + ('\n\n## 无 LibreOffice 引擎试验版\n\n' + OFFICE_TRIAL_NOTICE.replace('\r\n', '\n')).encode('utf-8')


def mark_office_trial(manifest):
    manifest['office_capability'] = {'schema': 'workbench/office-engine-trial-v1', 'mode': 'python-docx-xlsx', 'omitted_packages': list(OFFICE_ENGINE_OMISSIONS)}
    manifest['limitations'].append('LibreOffice conversion, rendering and some office skills unavailable; Python reads DOCX and XLSX data within documented limits')


def windows_io_path(value):
    path = Path(value).resolve()
    name = str(path)
    if os.name != 'nt' or name.startswith('\\\\?\\'):
        return path
    return Path('\\\\?\\UNC\\' + name[2:] if name.startswith('\\\\') else '\\\\?\\' + name)


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode('utf-8')


def native_path(value):
    name = str(value)
    if name.startswith('\\\\?\\UNC\\'):
        return '\\\\' + name[8:]
    return name[4:] if name.startswith('\\\\?\\') else name


def safe_name(name):
    parts = name.split('/')
    return bool(name) and not name.startswith('/') and '\\' not in name and ':' not in name and all(p and p not in ('.', '..') and p not in FORBIDDEN_PARTS and not p.startswith('.env') for p in parts)


def regular_file(file, allowed_root):
    file, allowed_root = Path(file), Path(allowed_root).resolve()
    if file.is_symlink() or not file.is_file() or not file.resolve().is_relative_to(allowed_root):
        raise ValueError('PORTABLE_UNSAFE_SOURCE:' + str(file))
    return file


def read_regular(file, allowed_root):
    return regular_file(file, allowed_root).read_bytes()


def write_file(stage, relative, data):
    if not safe_name(relative):
        raise ValueError('PORTABLE_UNSAFE_PATH:' + relative)
    if PRIVATE_KEY_BLOCK.search(data):
        raise ValueError('PORTABLE_PRIVATE_KEY_BLOCK_REJECTED:' + relative)
    destination = windows_io_path(stage / relative)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        if destination.read_bytes() != data:
            raise ValueError('PORTABLE_DUPLICATE_DIFFERENT_FILE:' + relative)
        return
    with destination.open('xb') as stream:
        stream.write(data)


def tree_files(source, destination, *, omit_modules=False):
    source = Path(source)
    browser = destination.startswith('runtime/browsers/')
    if source.is_symlink() or not source.is_dir():
        raise ValueError('PORTABLE_SOURCE_DIRECTORY_INVALID:' + str(source))
    for directory, folders, files in os.walk(source, followlinks=False):
        base = Path(directory)
        if browser:
            # The Playwright cache can also contain local Chrome profiles,
            # crash reports and downloaded dictionaries from previous runs.
            folders[:] = [n for n in folders if n.casefold() not in
                          ('user data', 'crashpad', 'crash reports', 'dictionaries', '%systemdrive%')]
        for name in folders:
            if (base / name).is_symlink():
                raise ValueError('PORTABLE_SYMLINK_REJECTED:' + str(base / name))
        folders[:] = sorted(n for n in folders if n not in FORBIDDEN_PARTS and not n.startswith('.env') and not (omit_modules and n == 'node_modules'))
        for name in sorted(files):
            if name in FORBIDDEN_PARTS or name.startswith('.env'):
                continue
            if browser and name.casefold().endswith(('.log', '.dmp', '.tmp')):
                continue
            relative = (Path(destination) / (base / name).relative_to(source)).as_posix()
            yield relative, regular_file(base / name, source)


def copy_tree(stage, source, destination, *, omit_modules=False):
    for name, file in tree_files(source, destination, omit_modules=omit_modules):
        write_file(stage, name, file.read_bytes())


def applicable(values, target):
    if not values:
        return True
    if '!' + target in values:
        return False
    positive = [x for x in values if not x.startswith('!')]
    return not positive or target in positive


def collect_component(inputs, source, destination, expected_version):
    source = Path(source).resolve()
    package = json.loads(read_regular(source / 'package.json', source))
    if package.get('name') != '@offline/device-license' or package.get('version') != expected_version:
        raise ValueError('PORTABLE_LICENSE_COMPONENT_IDENTITY_MISMATCH')
    names = list(LOCAL_COMPONENT_FILES) + [p.relative_to(source).as_posix() for p in (source / 'core').rglob('*.mjs')]
    records = []
    for name in sorted(set(names)):
        data = read_regular(source / name, source)
        if SOURCE.SECRET.search(data):
            raise ValueError('PORTABLE_COMPONENT_PRIVATE_KEY:' + name)
        inputs[destination + '/' + name] = data
        records.append({'path': name, 'bytes': len(data), 'sha256': digest(data)})
    return {'name': package['name'], 'version': expected_version, 'files': records, 'content_sha256': digest(json_bytes(records))}


def collect_dependencies(inputs, root, relative, *, without_libreoffice=False):
    base = root / relative
    lock = json.loads(read_regular(base / 'package-lock.json', root))
    records, components = [], []
    omitted = 0
    for name, item in sorted(lock['packages'].items()):
        if not name.startswith('node_modules/') or item.get('dev'):
            continue
        if not applicable(item.get('os'), 'win32') or not applicable(item.get('cpu'), 'x64'):
            continue
        # Only FreeBSD and WebContainers pull in Sharp's WASM backend.
        if (item.get('optional') and name in ('node_modules/@img/sharp-wasm32', 'node_modules/@emnapi/runtime')
                and 'node_modules/@img/sharp-win32-x64' in lock['packages']):
            continue
        if without_libreoffice and relative in OFFICE_ENGINE_VERSIONS and name == OFFICE_ENGINE_PACKAGE:
            if item.get('optional') is not True or item.get('version') != OFFICE_ENGINE_VERSIONS[relative] or item.get('os') != ['win32'] or item.get('cpu') != ['x64']:
                raise ValueError('PORTABLE_OFFICE_TRIAL_LOCK_MISMATCH:' + relative)
            omitted += 1
            continue
        source = base / name
        destination = (Path(relative) / name).as_posix()
        if item.get('link'):
            if name != 'node_modules/@offline/device-license':
                raise ValueError('PORTABLE_UNRECOGNIZED_LOCAL_DEPENDENCY:' + name)
            linked = lock['packages'].get(item.get('resolved'), {})
            components.append(collect_component(inputs, base / item['resolved'], destination, linked.get('version')))
            records.append({'path': destination, 'version': linked.get('version'), 'source': 'explicit-component-runtime-whitelist'})
            continue
        manifest = json.loads(read_regular(source / 'package.json', root))
        if manifest.get('version') != item.get('version'):
            raise ValueError('PORTABLE_DEPENDENCY_VERSION_MISMATCH:' + destination)
        inputs.update(tree_files(source, destination, omit_modules=True))
        records.append({'path': destination, 'version': item['version'], 'lock_integrity': item.get('integrity')})
    if without_libreoffice and relative in OFFICE_ENGINE_VERSIONS and omitted != 1:
        raise ValueError('PORTABLE_OFFICE_TRIAL_LOCK_MISMATCH:' + relative)
    return records, components


def copy_dependencies(stage, root, relative, *, without_libreoffice=False):
    inputs = {}
    result = collect_dependencies(inputs, root, relative, without_libreoffice=without_libreoffice)
    for name, source in inputs.items():
        write_file(stage, name, source.read_bytes() if isinstance(source, Path) else source)
    return result


def validate_trust(file, node):
    value = json.loads(Path(file).read_text(encoding='utf-8-sig'))
    if set(value) != {'schema', 'product', 'profileId', 'publicKey'} or value['schema'] != 'workbench/license-trust-v1' or value['product'] != 'ui-test-agent' or value['profileId'] != 'windows-baseboard-v1' or not isinstance(value['publicKey'], str):
        raise ValueError('PORTABLE_TRUST_INVALID')
    if 'PRIVATE KEY' in value['publicKey']:
        raise ValueError('PORTABLE_PRIVATE_KEY_REJECTED')
    if not re.fullmatch(r'-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\s*', value['publicKey']):
        raise ValueError('PORTABLE_PUBLIC_KEY_FORMAT_INVALID')
    checked = subprocess.run([str(node), '-e', "const k=require('node:crypto').createPublicKey(process.argv[1]);if(k.asymmetricKeyType!=='rsa'||k.asymmetricKeyDetails.modulusLength!==3072||k.asymmetricKeyDetails.publicExponent!==65537n)process.exit(1)", '--', value['publicKey']], capture_output=True, timeout=10)
    if checked.returncode:
        raise ValueError('PORTABLE_PUBLIC_KEY_INVALID')
    return value


def deployment_policy(args, node):
    no_license = bool(getattr(args, 'no_device_license', False))
    trust_file = getattr(args, 'trust_file', None)
    if no_license:
        if trust_file:
            raise ValueError('PORTABLE_LICENSE_MODE_CONFLICT')
        return {'required': False, 'trust': None}
    if not trust_file:
        raise ValueError('PORTABLE_EXPLICIT_LICENSE_MODE_REQUIRED')
    return {'required': True, 'trust': validate_trust(trust_file, node)}


def read_python_embed(file):
    # Pin the official python.org Windows x64 embeddable archive, including
    # the unmodified Python and third-party license notices.
    payload = Path(file).read_bytes()
    if digest(payload) != PYTHON_ARCHIVE_SHA256:
        raise ValueError('PORTABLE_PYTHON_ARCHIVE_SHA256_MISMATCH')
    with ZipFile(io.BytesIO(payload)) as archive:
        items = archive.infolist()
        names = [item.filename for item in items]
        required = {'python.exe', 'python314.dll', 'python3.dll', 'python314.zip',
                    'python314._pth', 'LICENSE.txt', 'pyexpat.pyd', '_elementtree.pyd',
                    'vcruntime140.dll', 'vcruntime140_1.dll'}
        if len(names) != len(set(names)) or not required.issubset(names) or any(
            not safe_name(item.filename) or item.is_dir() or ((item.external_attr >> 16) & 0o170000) == 0o120000
            for item in items
        ) or sum(item.file_size for item in items) > 100 * 1024 * 1024:
            raise ValueError('PORTABLE_PYTHON_ARCHIVE_INVALID')
        return {item.filename: archive.read(item) for item in items}


def verify_python_runtime(stage):
    python = Path(native_path(stage)) / 'runtime/python/python.exe'
    wheels = python.parent / 'wheels'
    check = subprocess.run([str(python), '-I', '-B', '-c',
        "import sys,io,json,zipfile,hashlib,xml.etree.ElementTree,pyexpat,pathlib;"
        "sys.path[:0]=[str(p) for p in pathlib.Path(sys.argv[1]).glob('*.whl')];"
        "import openpyxl,openpyxl.xml,defusedxml;"
        "assert sys.version_info[:3]==(3,14,10) and sys.maxsize>2**32 and openpyxl.__version__=='3.1.5' and openpyxl.xml.DEFUSEDXML;"
        "print('PYTHON_RUNTIME_OK')", str(wheels)],
        capture_output=True, text=True, encoding='utf-8', timeout=20,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if check.returncode or check.stdout.strip() != 'PYTHON_RUNTIME_OK':
        raise ValueError('PORTABLE_PYTHON_RUNTIME_INVALID:' + check.stderr.strip()[:1000])


def read_xlsx_wheels(root):
    wheels = {}
    for name, expected in XLSX_WHEELS.items():
        wheels[name] = read_regular(root / 'workbench/vendor/python-wheels' / name, root)
        if digest(wheels[name]) != expected:
            raise ValueError('PORTABLE_XLSX_WHEEL_SHA256_MISMATCH:' + name)
    return wheels


def add_windows_templates(content, root):
    # The download must be identical to the active workbench template. Only
    # the protected legacy example needs its generated distributable copy.
    download = 'workbench/web-v2/test-case-template.xlsx'
    example = 'workbench/examples/M3A_CASE_IMPORT_TEMPLATE_V1.xlsx'
    for name, source in ((download, root / download), (example, root / 'packaging/templates' / Path(example).name)):
        data = read_regular(source, root)
        with ZipFile(io.BytesIO(data)) as workbook:
            workbook.read('xl/workbook.xml')
            workbook.read('xl/worksheets/sheet1.xml')
        content[name] = data


def link_runtime(source, destination, records):
    # Only link the private, content-addressed cache and a fresh staging tree.
    # Never link a live dependency, installed program or customer directory.
    for item in records:
        if item['layer'] != 'runtime':
            continue
        name = item['path']
        if not safe_name(name):
            raise ValueError('PORTABLE_UNSAFE_PATH:' + name)
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        os.link(regular_file(source / name, source), target)


def build(args):
    if os.name != 'nt':
        raise ValueError('PORTABLE_BUILD_REQUIRES_WINDOWS_X64')
    root = Path(args.root).resolve()
    stage = Path(args.stage).resolve()
    archive_path = args.output.resolve() if args.output else None
    app_layer = getattr(args, 'app_layer_output', None)
    outputs = [p.resolve() for p in (archive_path, app_layer) if p]
    if (stage == root or root.is_relative_to(stage) or stage.exists() or len(set(outputs)) != len(outputs)
            or any(p.exists() or p.is_relative_to(stage) for p in outputs)):
        raise ValueError('PORTABLE_REQUIRES_NEW_STAGE_AND_ARCHIVE')
    if not outputs:
        raise ValueError('PORTABLE_OUTPUT_REQUIRED')
    python_files = read_python_embed(args.python_embed)
    wheel_files = read_xlsx_wheels(root)
    node = Path(args.node).resolve()
    version = subprocess.check_output([str(node), '-p', "process.version+' '+process.platform+' '+process.arch"], timeout=10, text=True).strip()
    match = re.fullmatch(r'v(\d+)\.\d+\.\d+ win32 x64', version)
    if not match or int(match[1]) < 22:
        raise ValueError('PORTABLE_NODE_VERSION_INVALID')
    policy = deployment_policy(args, node)
    node_license = Path(args.node_license).read_bytes()
    if b'Permission is hereby granted' not in node_license or len(node_license) < 1000:
        raise ValueError('PORTABLE_NODE_LICENSE_REQUIRED')
    content = SOURCE.collect(root)
    add_windows_templates(content, root)
    office_trial = bool(getattr(args, 'without_libreoffice', False))
    if office_trial:
        add_office_trial_notice(content)
    # Installed dependency trees can exceed MAX_PATH even when the package root
    # is short. Keep validation canonical, then use Windows extended paths for
    # every recursive I/O operation; ZIP member names remain relative.
    root = windows_io_path(root)
    stage = windows_io_path(stage)
    # Package the explicitly selected policy; omission never disables licensing.
    content[POLICY] = b'// Generated explicit deployment policy.\nexport const deploymentPolicy = ' + json_bytes(policy).rstrip() + b';\n'
    runtime = {name: data for name, data in content.items() if classify_layer(name) == 'runtime'}
    dependencies, components = [], []
    for relative in ('.', 'workbench', 'harness-probe', 'workbench/native'):
        deps, local = collect_dependencies(runtime, root, relative, without_libreoffice=office_trial)
        dependencies.extend(deps)
        components.extend(local)
    runtime['runtime/node/node.exe'] = regular_file(node, node.parent)
    runtime['runtime/node/LICENSE'] = node_license
    for name, data in python_files.items():
        runtime['runtime/python/' + name] = data
    for name, data in wheel_files.items():
        runtime['runtime/python/wheels/' + name] = data
    browsers = json.loads((root / 'workbench/node_modules/playwright-core/browsers.json').read_text(encoding='utf8'))['browsers']
    browser_root = windows_io_path(args.browsers)
    browser_records = []
    for name in ('chromium', 'chromium-headless-shell', 'ffmpeg', 'winldd'):
        config = next(item for item in browsers if item['name'] == name)
        directory = name.replace('-', '_') + '-' + config['revision']
        runtime.update(tree_files(browser_root / directory, 'runtime/browsers/' + directory))
        browser_records.append({'name': name, 'revision': config['revision'], 'version': config.get('browserVersion')})
    # Hash actual inputs (including installed dependency bytes), not just lockfile versions.
    # Reuse requires an exact hash match and still runs the full native verifier.
    records = [file_record(name, source.read_bytes() if isinstance(source, Path) else source)
               for name, source in runtime.items()]
    runtime_hash = compute_runtime_hash(records)
    prepare_release(content, runtime_hash, args.version, args.build_number)
    cache = windows_io_path(args.runtime_cache) / runtime_hash if args.runtime_cache else None
    cache_hit = bool(cache and cache.is_dir())
    stage.mkdir(parents=True, exist_ok=False)
    if cache_hit:
        link_runtime(cache, stage, records)
    else:
        for name, source in runtime.items():
            write_file(stage, name, source.read_bytes() if isinstance(source, Path) else source)
    for name, data in content.items():
        if classify_layer(name) == 'app':
            write_file(stage, name, data)
            records.append(file_record(name, data))
    records.sort(key=lambda item: item['path'])
    manifest = {'schema': 'workbench/portable-package-v1', 'status': 'PENDING_ACCEPTANCE', 'release': json.loads(content['workbench/release.json']), 'platform': 'win32-x64', 'entry': 'http://127.0.0.1:4322/workspace/', 'node_version': version.split()[0], 'python_version': PYTHON_VERSION, 'python_embed_sha256': PYTHON_ARCHIVE_SHA256, 'browser_version': browser_records[0]['version'], 'browsers': browser_records, 'dependencies': dependencies, 'local_components': components, 'source_sha256': digest(json_bytes([{'path': n, 'sha256': digest(b)} for n, b in sorted(content.items())])), 'includes_credentials': False, 'model_enabled_by_default': False, 'license_required': policy['required'], 'trust_public_key_sha256': digest(policy['trust']['publicKey'].encode()) if policy['required'] else None, 'files': records, 'limitations': ['candidate on current Windows host; clean Windows is not verified', 'hash manifest is not publisher code signing or tamper resistance', 'model API use requires separate user credential and network'] + (['hardware change acceptance requires actual second hardware environment'] if policy['required'] else [])}
    manifest.update(runtime_compat=RUNTIME_COMPAT, runtime_hash=runtime_hash)
    if office_trial:
        mark_office_trial(manifest)
    write_file(stage, MANIFEST, json_bytes(manifest))
    # Preserve a diagnostic of the raw stage. Some hosts expose different
    # process byte views for loose files; the serialized ZIP is the deliverable.
    # A failed loose-stage check must never be reported as verified.
    native_stage = native_path(stage)
    native_check = subprocess.run([str(node), str(Path(native_stage) / 'workbench/scripts/verify-portable.mjs'), native_stage],
                                  capture_output=True, text=True, encoding='utf-8', timeout=VERIFY_TIMEOUT_SECONDS)
    native_result = {'status': 'RAW_STAGE_NOT_VERIFIED', 'exit_code': native_check.returncode,
                     'diagnostic': (native_check.stderr.strip() or 'verification returned no valid receipt')[:1000]}
    if native_check.returncode == 0:
        try:
            parsed = json.loads(native_check.stdout)
            if parsed.get('status') == 'PORTABLE_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE' and parsed.get('files') == len(records):
                native_result = parsed
        except (ValueError, TypeError) as error:
            native_result['diagnostic'] = str(error)
    if (app_layer or cache) and native_result['status'] != 'PORTABLE_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE':
        raise ValueError('PORTABLE_NATIVE_STAGE_REJECTED:' + native_result['diagnostic'])
    verify_python_runtime(stage)
    if cache and not cache_hit:
        cache.parent.mkdir(parents=True, exist_ok=True)
        pending = Path(tempfile.mkdtemp(dir=cache.parent))
        link_runtime(stage, pending, records)
        pending.rename(cache)
    if app_layer:
        write_app_layer(stage, windows_io_path(app_layer), manifest, args.updater_exe)
    result = {'status': 'PORTABLE_CANDIDATE_BUILT_NOT_PRODUCT_ACCEPTANCE', 'native_stage_verification': native_result,
              'stage': native_stage, 'runtime_hash': runtime_hash, 'runtime_compat': RUNTIME_COMPAT,
              'runtime_cache_hit': cache_hit, 'file_count': len(records),
              'bytes_uncompressed': sum(record['bytes'] for record in records), 'dependency_count': len(dependencies),
              'local_components': components, 'node_version': manifest['node_version'], 'browser_version': manifest['browser_version']}
    if not archive_path:
        return result
    archive_path = windows_io_path(archive_path)
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(archive_path, 'x', compression=ZIP_DEFLATED, compresslevel=6, allowZip64=True) as archive:
        for file in sorted(p for p in stage.rglob('*') if p.is_file()):
            item = ZipInfo(file.relative_to(stage).as_posix(), date_time=(2020, 1, 1, 0, 0, 0))
            item.compress_type = ZIP_DEFLATED
            item.external_attr = 0o100644 << 16
            with archive.open(item, 'w', force_zip64=True) as out, file.open('rb') as stream:
                shutil.copyfileobj(stream, out)
    # Independently read every ZIP entry with the Windows Node runtime. Bind
    # the serialized manifest to the exact builder manifest, then check all
    # entry lengths and hashes; an invalid archive receives no build receipt.
    check = subprocess.run([str(node), str(Path(native_path(root)) / 'workbench/scripts/verify-portable-archive.mjs'),
                            native_path(archive_path), digest(json_bytes(manifest))],
                           capture_output=True, text=True, encoding='utf-8', timeout=VERIFY_TIMEOUT_SECONDS)
    if check.returncode != 0:
        raise ValueError('PORTABLE_NATIVE_ARCHIVE_REJECTED:' + (check.stderr.strip() or 'verification failed')[:1000])
    archive_result = json.loads(check.stdout)
    if archive_result.get('status') != 'PORTABLE_ARCHIVE_BYTES_VERIFIED_NOT_PRODUCT_ACCEPTANCE' or archive_result.get('files') != len(records):
        raise ValueError('PORTABLE_NATIVE_ARCHIVE_RESULT_INVALID')
    return {**result, 'native_archive_verification': archive_result, 'archive': str(archive_path),
            'zip_bytes': archive_path.stat().st_size, 'zip_sha256': digest(archive_path.read_bytes())}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default=ROOT, type=Path)
    parser.add_argument('--stage', required=True, type=Path)
    parser.add_argument('--output', type=Path, help='Full portable ZIP; optional when emitting the app layer')
    parser.add_argument('--app-layer-output', type=Path)
    parser.add_argument('--updater-exe', type=Path)
    parser.add_argument('--runtime-cache', type=Path, help='Private runtime cache on the same volume as --stage')
    parser.add_argument('--version')
    parser.add_argument('--build-number', type=int)
    parser.add_argument('--node', required=True, type=Path)
    parser.add_argument('--node-license', required=True, type=Path)
    parser.add_argument('--python-embed', required=True, type=Path, help='Official Python 3.14.10 Windows x64 embeddable ZIP with pinned SHA-256')
    parser.add_argument('--browsers', required=True, type=Path)
    parser.add_argument('--without-libreoffice', action='store_true', help='Explicit limited trial: omit the two Windows LibreOffice native engines; Office conversion and rendering are unavailable')
    license_mode = parser.add_mutually_exclusive_group(required=True)
    license_mode.add_argument('--trust-file', '--TrustFile', type=Path)
    license_mode.add_argument('--no-device-license', action='store_true', help='Explicit engineer trial without device activation')
    print(json.dumps(build(parser.parse_args()), ensure_ascii=False, indent=2))
