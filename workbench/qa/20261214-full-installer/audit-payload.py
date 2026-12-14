"""Compare release inputs and packaging metadata without opening a workbench."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import runpy
import zipfile


def sha(data):
    return hashlib.sha256(data).hexdigest()


def audit(program):
    root = Path(__file__).resolve().parents[3]
    pkg = runpy.run_path(str(root / 'workbench/scripts/package-portable.py'))
    manifest = (program / 'portable-manifest.json').read_bytes()
    metadata = json.loads(manifest)
    assert metadata['platform'] == 'win32-x64'
    assert metadata['release'] == json.loads((root / 'workbench/release.json').read_bytes())
    assert metadata['release']['version'] == '0.2.0-native.20261214.3'
    assert metadata['entry'] == 'http://127.0.0.1:4322/workspace/'
    assert not metadata['includes_credentials'] and not metadata['model_enabled_by_default']
    assert not metadata['license_required'] and 'office_capability' not in metadata
    assert metadata['python_embed_sha256'] == pkg['PYTHON_ARCHIVE_SHA256']
    records = {item['path']: item for item in metadata['files']}
    assert len({name.casefold() for name in records}) == len(metadata['files'])
    for name in records:
        assert pkg['safe_name'](name), name
        path = name.casefold()
        assert not path.startswith(('workbench/qa/', 'workbench/tests/', 'docs/requirements/', 'artifacts/', 'dist/')), name
        assert not path.endswith(('.local.json', '.dpapi', '.pfx', '.p12', '.log', '.dmp', '.key', '.sqlite')), name
        assert not set(path.split('/')) & {'user data', 'crashpad', 'case-library'}, name
        # Chromium stores a file named Cookies. Undici ships JS modules under
        # lib/web/cookies/, which must stay present for HTTP handling.
        assert path.rsplit('/', 1)[-1] not in {
            'codegate-config.json', 'codegate-sync.json', 'login data', 'cookies',
            'credentials.json', 'workspace-profile.json', 'sessions.db',
        }, name
    for path in ('workbench/.local', 'workbench/scripts/start-workbench.local.json'):
        assert not (program / path).exists(), path
    files = pkg['SOURCE'].collect(root)
    pkg['add_windows_templates'](files, root)
    files[pkg['POLICY']] = (b'// Generated explicit deployment policy.\nexport const deploymentPolicy = '
                            + pkg['json_bytes']({'required': False, 'trust': None}).rstrip() + b';\n')
    digest = sha(pkg['json_bytes']([{'path': name, 'sha256': sha(data)} for name, data in sorted(files.items())]))
    assert digest == metadata['source_sha256']
    for name, data in files.items():
        assert records[name]['sha256'] == sha(data) and (program / name).read_bytes() == data, name
    assert not pkg['SOURCE'].LEGACY_PROBE_FILES.intersection(records)
    for name in ('workbench/server/requirements/local-python-reader', 'workbench/server/windows/owned-process'):
        build = json.loads(files[name + '.build.json'])
        assert build['sha256'] == sha(files[name + '.exe']), name
    for scope in ('workbench/native', 'harness-probe'):
        engine = scope + '/node_modules/@deepseek-ai/libreoffice-kit-win32-x64/'
        assert engine + 'package.json' in records
        assert any(n.startswith(engine) and n.endswith('.exe') for n in records)
    template = 'workbench/web-v2/test-case-template.xlsx'
    assert files[template] == (root / template).read_bytes()
    with zipfile.ZipFile(io.BytesIO(files[template])) as book:
        assert book.testzip() is None
        words = ''.join(book.read(n).decode('utf8') for n in book.namelist() if n.endswith('.xml'))
        assert '只看最终结果' in words and '逐步预期必须填写' not in words
    return dict(release=metadata['release']['version'], files=len(records), payload_bytes=sum(f['bytes'] for f in records.values()),
                source_files=len(files), dependencies=len(metadata['dependencies']), source_sha256=digest,
                manifest_sha256=sha(manifest), template_sha256=sha(files[template]), node=metadata['node_version'],
                python=metadata['python_version'], browser=metadata['browser_version'], office_engines=2,
                local_profile_or_log=False, includes_credentials=False, model_default=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('program', type=Path)
    if not __debug__:
        raise SystemExit('Validation requires assertions')
    print(json.dumps(audit(parser.parse_args().program.resolve()), indent=2))
