"""Build the offline workspace-stability-v3 (+ux.3) upgrade from verified program baselines."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
BASE_VERSION = '0.1.1-native.20261118.assistant-transfer'
BASE_VERSIONS = {BASE_VERSION, BASE_VERSION + '+native-ca.1', BASE_VERSION + '+native-ca.1+stability.2'}
PAYLOAD = ('workbench/web-v2/error-messages.js',)
EDITS = (
    'harness-probe/src/process-control.mjs',
    'workbench/server/app.mjs',
    'workbench/server/backend-manager.mjs',
    'workbench/server/backend/execution.mjs',
    'workbench/server/batches.mjs',
    'workbench/server/build/candidate-trials.mjs',
    'workbench/server/build/development-task.mjs',
    'workbench/server/build/evidence-budget.mjs',
    'workbench/server/build/manager.mjs',
    'workbench/server/build/project-trial-authorization.mjs',
    'workbench/server/build/step-replay-worker.mjs',
    'workbench/server/build/step-replay.mjs',
    'workbench/server/build/user-workflow.mjs',
    'workbench/server/build/window-recorder.mjs',
    'workbench/server/case-assistant/dsh-client.mjs',
    'workbench/server/case-assistant/json-recovery.mjs',
    'workbench/server/case-assistant/manager.mjs',
    'workbench/server/case-assistant/mcp-session.mjs',
    'workbench/server/case-assistant/prompt.mjs',
    'workbench/server/case-assistant/store.mjs',
    'workbench/server/cases/manager.mjs',
    'workbench/server/cases/script-package.mjs',
    'workbench/server/executor.mjs',
    'workbench/server/index.mjs',
    'workbench/server/integrity.mjs',
    'workbench/server/native-dsh/client.mjs',
    'workbench/server/native-dsh/console.mjs',
    'workbench/server/native-dsh/continuous-recording.mjs',
    'workbench/server/native-dsh/drafts.mjs',
    'workbench/server/native-dsh/evidence-result.mjs',
    'workbench/server/native-dsh/evidence-runtime.mjs',
    'workbench/server/native-dsh/executor.mjs',
    'workbench/server/native-dsh/host-lock.mjs',
    'workbench/server/native-dsh/imported-source.mjs',
    'workbench/server/native-dsh/manager.mjs',
    'workbench/server/native-dsh/report-records.mjs',
    'workbench/server/native-dsh/reruns.mjs',
    'workbench/server/native-dsh/routes.mjs',
    'workbench/server/project-automation.mjs',
    'workbench/server/project-environments.mjs',
    'workbench/server/project-target-access.mjs',
    'workbench/server/report-download.mjs',
    'workbench/server/report-snapshots.mjs',
    'workbench/server/request-receipts.mjs',
    'workbench/server/requirements-routes.mjs',
    'workbench/server/requirements/local-python-reader.build.json',
    'workbench/server/requirements/local-python-reader.cs',
    'workbench/server/requirements/local-python-reader.exe',
    'workbench/server/requirements/local-python-reader.mjs',
    'workbench/server/requirements/manager.mjs',
    'workbench/server/requirements/python-docx-reader.mjs',
    'workbench/server/requirements/python-local-snapshot.py',
    'workbench/server/requirements/python-xlsx-reader.mjs',
    'workbench/server/requirements/store.mjs',
    'workbench/server/requirements/workspace-store.mjs',
    'workbench/server/script-operations.mjs',
    'workbench/server/service-activity.mjs',
    'workbench/server/service-shutdown.mjs',
    'workbench/server/skills/config-isolation.mjs',
    'workbench/server/store.mjs',
    'workbench/server/track-completion.mjs',
    'workbench/server/windows/owned-process.build.json',
    'workbench/server/windows/owned-process.cs',
    'workbench/server/windows/owned-process.exe',
    'workbench/server/windows/owned-process.mjs',
    'workbench/server/workbench-window.mjs',
    'workbench/web-v2/api.js',
    'workbench/web-v2/app.js',
    'workbench/web-v2/backend-bulk-review.js',
    'workbench/web-v2/backend.js',
    'workbench/web-v2/batch-view.js',
    'workbench/web-v2/case-assistant.js',
    'workbench/web-v2/case-lifecycle.js',
    'workbench/web-v2/case-review.js',
    'workbench/web-v2/demonstration-control.html',
    'workbench/web-v2/demonstration-control.js',
    'workbench/web-v2/demonstrations.js',
    'workbench/web-v2/diagnostics-ui.js',
    'workbench/web-v2/execution-list.js',
    'workbench/web-v2/execution-media.js',
    'workbench/web-v2/execution-notes.js',
    'workbench/web-v2/frontend-handoffs.js',
    'workbench/web-v2/history.js',
    'workbench/web-v2/local-document.js',
    'workbench/web-v2/manual-check-ui.js',
    'workbench/web-v2/model-settings.js',
    'workbench/web-v2/native-console-view.js',
    'workbench/web-v2/native-dsh.js',
    'workbench/web-v2/project-setup.js',
    'workbench/web-v2/project-target-access.js',
    'workbench/web-v2/project-test-progress.js',
    'workbench/web-v2/project-workflow.js',
    'workbench/web-v2/record-polling.js',
    'workbench/web-v2/reports.js',
    'workbench/web-v2/requirements-api.js',
    'workbench/web-v2/requirements.css',
    'workbench/web-v2/requirements.js',
    'workbench/web-v2/script-actions.js',
    'workbench/web-v2/styles.css',
    'workbench/web-v2/test-blockers.js',
    'workbench/web-v2/test-history.js',
    'workbench/web-v2/test-progress.js',
    'workbench/web-v2/workflow.js',
    'workbench/web-v2/workspace-sync.js',
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(name):
    data = (ROOT / name).read_bytes()
    if name.endswith('.exe'):
        return data
    try:
        data.decode('utf-8')
    except UnicodeDecodeError:
        return data
    return data.replace(b'\r\n', b'\n')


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
        'id': 'workspace-stability-v3',
        'title': '工作台稳定性与操作体验升级',
        'requirement': 'REQ-0042 + REQ-0043 + REQ-0044 + REQ-0045',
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
    files['upgrade.mjs'] = (ROOT / 'workbench/scripts/incremental-upgrade.mjs').read_bytes()
    files['升级说明.md'] = (ROOT / 'workbench/docs/workspace-native-upgrade.md').read_bytes()
    if bootstrap is not None:
        files['升级测试工作台.exe'] = bootstrap.read_bytes()

    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'w' if overwrite else 'x', compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(files.items()):
            archive.writestr(name, data)
        entries = archive.namelist()
        if any({'runtime', 'node_modules'}.intersection(name.split('/')) for name in entries):
            raise ValueError('UPGRADE_ENVIRONMENT_REJECTED')

    return {'status': 'INCREMENTAL_UPGRADE_BUILT_PENDING_TARGET_VALIDATION', 'files': len(entries),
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
