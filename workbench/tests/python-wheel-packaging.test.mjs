import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const exec=promisify(execFile),root=fileURLToPath(new URL('../../',import.meta.url));

test('pinned Excel wheels load in the embedded Python with XML protection enabled',async()=>{
  const code="import importlib.util;from pathlib import Path;s=importlib.util.spec_from_file_location('p','workbench/scripts/package-portable.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m);w=m.read_xlsx_wheels(Path('.').resolve());assert len(w)==3;m.verify_python_runtime(Path('.').resolve());print('PINNED_EXCEL_RUNTIME_OK')";
  const result=await exec('python',['-B','-c',code],{cwd:root,windowsHide:true,timeout:30000});
  assert.match(result.stdout,/PINNED_EXCEL_RUNTIME_OK/);
});

test('a changed Excel wheel is rejected before it can be packaged',async()=>{
  const code="import importlib.util,tempfile,pathlib;s=importlib.util.spec_from_file_location('p','workbench/scripts/package-portable.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nwith tempfile.TemporaryDirectory(prefix='xlsx-wheel-test-') as tmp:\n t=pathlib.Path(tmp);d=t/'workbench/vendor/python-wheels';d.mkdir(parents=True);[(d/n).write_bytes(b'corrupt') for n in m.XLSX_WHEELS]\n try:m.read_xlsx_wheels(t);raise AssertionError('untrusted wheel accepted')\n except ValueError as e:assert str(e).startswith('PORTABLE_XLSX_WHEEL_SHA256_MISMATCH:')\nprint('CORRUPT_WHEEL_REJECTED')";
  const result=await exec('python',['-B','-c',code],{cwd:root,windowsHide:true,timeout:10000});
  assert.match(result.stdout,/CORRUPT_WHEEL_REJECTED/);
});
