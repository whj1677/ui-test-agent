"""Build the offline Native DSH batch recovery upgrade from verified baselines."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
BASE_VERSIONS = {'0.2.0-native.20261214.3', '0.2.0-native.20261214'}
PAYLOAD = (
    'workbench/server/native-dsh/batch-scheduler.mjs',
    'workbench/server/native-dsh/summary.mjs',
)
EDITS = (
    'workbench/server/app.mjs',
    'workbench/server/native-dsh/client.mjs',
    'workbench/server/native-dsh/completion.mjs',
    'workbench/server/native-dsh/console.mjs',
    'workbench/server/native-dsh/executor.mjs',
    'workbench/server/native-dsh/log-safety.mjs',
    'workbench/server/native-dsh/manager.mjs',
    'workbench/server/native-dsh/report-records.mjs',
    'workbench/server/native-dsh/reporter.mjs',
    'workbench/server/native-dsh/routes.mjs',
    'workbench/server/report-snapshots.mjs',
    'workbench/web-v2/batch-view.js',
    'workbench/web-v2/error-messages.js',
    'workbench/web-v2/native-console-view.js',
    'workbench/web-v2/native-dsh.js',
    'workbench/web-v2/project-test-progress.js',
    'workbench/web-v2/test-history.js',
    'workbench/web-v2/test-progress.css',
    'workbench/web-v2/test-progress.js',
    'workbench/web-v2/theme-apple.css',
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(name):
    return (ROOT / name).read_bytes()


def baseline_sha(baseline, name, entry):
    target = baseline / name
    if target.is_symlink():
        raise ValueError(f'UPGRADE_LINK_REFUSED: {target}')
    try:
        before = target.read_bytes()
    except FileNotFoundError:
        if entry is not None:
            raise ValueError(f'UPGRADE_FILE_MISSING: {target}') from None
        return None
    digest = sha(before)
    if entry is None or entry['bytes'] != len(before) or entry['sha256'] != digest:
        raise ValueError(f'UPGRADE_INSTALLED_FILE_CHANGED: {target}')
    return digest


def build(baselines, output, bootstrap=None, overwrite=False):
    records = {}
    base_versions = {}
    node_hashes = {}
    for baseline in baselines:
        manifest = json.loads((baseline / 'portable-manifest.json').read_text(encoding='utf-8-sig'))
        release = json.loads((baseline / 'workbench/release.json').read_text(encoding='utf-8-sig'))
        version = release['version']
        if version not in BASE_VERSIONS:
            raise ValueError(f'UPGRADE_VERSION_NOT_SUPPORTED: {version}')
        if version in base_versions:
            raise ValueError(f'UPGRADE_DUPLICATE_BASELINE_VERSION: {version}')
        records[baseline] = {item['path']: item for item in manifest['files']}
        base_versions[version] = None
        node_hashes[sha((baseline / 'runtime/node/node.exe').read_bytes())] = None

    definition = {
        'schema': 'workbench/incremental-upgrade-v1',
        'id': 'native-batch-recovery-v1',
        'title': '测试进度展示、大批量恢复与诊断日志增量更新',
        'requirement': 'REQ-0048',
        'environment_included': False,
        'node_sha256': list(node_hashes),
        'payload': [],
        'edits': [],
    }
    files = {}
    for name in PAYLOAD:
        for baseline, recorded in records.items():
            target = baseline / name
            if target.exists() or target.is_symlink() or name in recorded:
                raise ValueError(f'UPGRADE_NEW_FILE_ALREADY_EXISTS: {target}')
        data = source(name)
        files['payload/' + name] = data
        definition['payload'].append({'path': name, 'bytes': len(data), 'sha256': sha(data)})

    for name in EDITS:
        after = source(name)
        files['payload/' + name] = after
        before_hashes = dict.fromkeys(
            baseline_sha(baseline, name, recorded.get(name)) for baseline, recorded in records.items()
        )
        after_sha = sha(after)
        definition['edits'].append({'path': name, 'variants': [{
            'before_sha256': before_sha,
            'after_sha256': after_sha,
            'bytes': len(after),
            'payload': True,
        } for before_sha in before_hashes]})

    files['upgrade.json'] = (json.dumps(definition, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    files['upgrade.mjs'] = source('workbench/scripts/incremental-upgrade.mjs')
    files['升级说明.md'] = source('workbench/docs/native-batch-recovery-upgrade.md')
    if bootstrap is not None:
        files['升级测试工作台.exe'] = bootstrap.read_bytes()

    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'w' if overwrite else 'x', compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(files.items()):
            archive.writestr(name, data)

    return {'status': 'INCREMENTAL_UPGRADE_BUILT_PENDING_TARGET_VALIDATION', 'files': len(files),
            'bytes': output.stat().st_size, 'sha256': sha(output.read_bytes()),
            'payload_files': len(PAYLOAD), 'edited_program_files': len(EDITS), 'base_versions': list(base_versions)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', action='append', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--bootstrap', type=Path)
    parser.add_argument('--overwrite', action='store_true')
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.baseline, args.output, args.bootstrap, args.overwrite), ensure_ascii=False))
    except (OSError, ValueError, KeyError) as error:
        parser.error(str(error))
