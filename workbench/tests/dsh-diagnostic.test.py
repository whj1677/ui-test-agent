"""Exercise the distributable CMD, without starting a workbench or calling models."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import unittest
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[2]
QA = ROOT / 'workbench/qa/20261106-dsh-diagnostic'
ARCHIVE = Path(os.environ.get('UITA_DIAG_ARCHIVE', 'E:/测试Agent执行器诊断.zip'))


class DiagnosticDeliveryTests(unittest.TestCase):
    def run_entry(self, fault):
        run = QA / ('入口验证 中文 空格 & ! ' + fault.replace(':', '-') + '-' + uuid.uuid4().hex[:6])
        run.mkdir(parents=True)
        with zipfile.ZipFile(ARCHIVE) as package:
            self.assertEqual(set(package.namelist()), {
                '测试Agent执行器诊断/开始诊断.cmd', '测试Agent执行器诊断/collect.ps1',
                '测试Agent执行器诊断/使用说明.txt'})
            package.extractall(run)
        tool = run / '测试Agent执行器诊断'
        # A portable install beside the tool, including a known-live PID and a malformed recovery lock.
        release = run / 'workbench/release.json'
        release.parent.mkdir(parents=True)
        release.write_text('{"version":"test-fixture"}', encoding='utf-8')
        home = run / 'workbench/.local/fresh25-b/data/native-dsh/runtime-home'
        home.mkdir(parents=True)
        lock = home / 'workbench-native-host.lock'
        lock.write_text(json.dumps({'schema': 'workbench/native-host-lock-v2',
                                   'owner': str(uuid.uuid4()), 'parent_pid': os.getpid(),
                                   'host_pid': None, 'started_at': '2026-11-06T00:00:00.000Z',
                                   'unexpected_secret': 'SECRET_MUST_NOT_LEAK_123456'}), encoding='utf-8')
        recovery = home / 'workbench-native-host.recovery.lock'
        recovery.write_text('{malformed SECRET_MUST_NOT_LEAK_123456', encoding='utf-8')
        before = {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in (lock, recovery, release)}
        env = dict(os.environ, UITA_DIAG_TEST_FAULT=fault)
        command = '"' + os.environ['COMSPEC'] + '" /d /s /c ""' + str(tool / '开始诊断.cmd') + '""'
        result = subprocess.run(command,
                                input=b'\r\n', stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                env=env, timeout=105)
        (run / 'entry-output.log').write_bytes(result.stdout)
        self.assertEqual(result.returncode, 0, result.stdout[-3000:])
        reports = list(tool.glob('测试Agent诊断结果-*.zip'))
        self.assertEqual(len(reports), 1)
        with zipfile.ZipFile(reports[0]) as archive:
            self.assertEqual(set(archive.namelist()), {'diagnostic.json', '诊断摘要.txt', 'progress.log'})
            contents = {name: archive.read(name).decode('utf-8-sig') for name in archive.namelist()}
        data = json.loads(contents['diagnostic.json'])
        self.assertEqual(set(data['stages']), {'processes', 'port', 'installation', 'locks', 'health'})
        self.assertTrue(data['completed_at'])
        self.assertTrue(data['simulated'])
        self.assertNotIn('SECRET_MUST_NOT_LEAK_123456', '\n'.join(contents.values()))
        self.assertNotIn('CommandLine', contents['diagnostic.json'])
        self.assertNotIn(os.environ['USERPROFILE'].replace('\\', '\\\\'), contents['diagnostic.json'])
        self.assertEqual(before, {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in before})
        self.assertIn('已有结果已保存', contents['progress.log'])
        return data, contents, run

    def test_delay_and_readonly_lock_evidence(self):
        data, contents, _ = self.run_entry('port:delay')
        self.assertEqual(data['stages']['port']['status'], 'OK')
        self.assertIn('正在等待', contents['progress.log'])
        installations = data['stages']['installation']['result']['data']['installations']
        self.assertTrue(any(i['version'] == 'test-fixture' for i in installations))
        locks = data['stages']['locks']['result']['data']['locks']
        fixture = next(i for i in locks if '入口验证' in i['path'] and i['path'].endswith('workbench-native-host.lock'))
        self.assertEqual(fixture['parent']['current']['pid'], os.getpid())
        self.assertEqual(fixture['parent']['comparison'], 'PRESENT_IDENTITY_UNCONFIRMED')
        malformed = next(i for i in locks if '入口验证' in i['path'] and i['path'].endswith('recovery.lock'))
        self.assertEqual(malformed['state'], 'READ_OR_PROCESS_QUERY_FAILED')

    def test_timeout_keeps_results_and_continues(self):
        data, contents, _ = self.run_entry('port:timeout')
        self.assertEqual(data['status'], 'PARTIAL')
        self.assertEqual(data['stages']['port']['status'], 'TIMEOUT')
        self.assertLess(data['stages']['port']['elapsed_seconds'], 19)
        self.assertEqual(data['stages']['processes']['status'], 'OK')
        self.assertEqual(data['stages']['installation']['status'], 'OK')
        self.assertIn('阶段结果：TIMEOUT', contents['progress.log'])

    def test_failure_keeps_results_and_dependency_is_explicit(self):
        data, contents, _ = self.run_entry('installation:failure')
        self.assertEqual(data['status'], 'PARTIAL')
        self.assertEqual(data['stages']['installation']['status'], 'FAILED')
        self.assertEqual(data['stages']['locks']['status'], 'FAILED')
        self.assertEqual(data['stages']['processes']['status'], 'OK')
        self.assertIn('读取本机工作台健康状态', contents['progress.log'])

    def test_final_package_evidence(self):
        # Checks the actual delivery and the already-observed Explorer double-click output;
        # does not rerun passed collection scenarios or start another workbench.
        final = ARCHIVE
        extracted = QA / '最终交付 中文 空格/测试Agent执行器诊断'
        with zipfile.ZipFile(final) as archive:
            self.assertIsNone(archive.testzip())
            for member in archive.namelist():
                name = Path(member).name
                self.assertEqual(archive.read(member), (extracted / name).read_bytes())
                self.assertEqual(archive.read(member), (ROOT / 'workbench/scripts/dsh-diagnostic' / name).read_bytes())
        results = list(extracted.glob('测试Agent诊断结果-*.zip'))
        self.assertEqual(len(results), 1)
        with zipfile.ZipFile(results[0]) as archive:
            data = json.loads(archive.read('diagnostic.json').decode('utf-8-sig'))
            self.assertEqual(data['status'], 'COMPLETE')
            self.assertFalse(data['simulated'])
            self.assertEqual(data['stages']['health']['result']['data']['service'], 'approved-test-workbench')
            self.assertTrue(data['stages']['installation']['result']['data']['installations'])
            self.assertTrue(data['stages']['locks']['result']['data']['locks'])
            self.assertIn('正在等待', archive.read('progress.log').decode('utf-8-sig'))


if __name__ == '__main__':
    unittest.main(verbosity=2)
