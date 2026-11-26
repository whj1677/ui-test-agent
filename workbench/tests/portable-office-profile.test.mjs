import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {isOfficeTrial,verifyDependencyScope} from '../scripts/verify-runtime-dependencies.mjs';

const exec=promisify(execFile),root=fileURLToPath(new URL('../../',import.meta.url));
const engine='node_modules/@deepseek-ai/libreoffice-kit-win32-x64';
const omitted=[`harness-probe/${engine}`,`workbench/native/${engine}`];
const trial=()=>({schema:'workbench/portable-package-v1',platform:'win32-x64',files:[],office_capability:{schema:'workbench/office-engine-trial-v1',mode:'python-docx-xlsx',omitted_packages:[...omitted]}});
const version={'harness-probe':'0.0.1','workbench/native':'0.1.5'};
async function temporary(fn){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'portable-office-profile-'));
  try{return await fn(dir);}finally{assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('portable-office-profile-'));await fs.rm(dir,{recursive:true,force:true});}
}
async function scope(app,relative) {
  const root=path.join(app,relative),required='node_modules/synthetic-required';
  await fs.mkdir(path.join(root,required),{recursive:true});
  await fs.writeFile(path.join(root,required,'package.json'),JSON.stringify({version:'1.2.3'}));
  const lock={packages:{[engine]:{version:version[relative],optional:true,os:['win32'],cpu:['x64']},[required]:{version:'1.2.3'}}};
  await fs.writeFile(path.join(root,'package-lock.json'),JSON.stringify(lock));
  return {root,required,lock};
}
const verify=(root,app)=>verifyDependencyScope(root,{appRoot:app,platform:'win32',arch:'x64'});

test('only the exact explicit trial profile authorizes the two declared omissions',()=>{
  assert.equal(isOfficeTrial(undefined),false);
  assert.equal(isOfficeTrial({schema:'workbench/portable-package-v1'}),false);
  assert.equal(isOfficeTrial(trial()),true);
  for(const mutate of [
    value=>value.office_capability.omitted_packages.push('node_modules/another-package'),
    value=>value.office_capability.omitted_packages.reverse(),
    value=>value.office_capability.mode='default',
    value=>value.office_capability.extra=true,
    value=>value.files.push({path:omitted[0]+'/package.json'}),
  ]){const value=trial();mutate(value);assert.throws(()=>isOfficeTrial(value),/RUNTIME_OFFICE_TRIAL_PROFILE_INVALID/);}
});

test('builder trial metadata is accepted by the actual dependency verifier',async()=>{
  const source="import importlib.util,json;from pathlib import Path;p=Path('workbench/scripts/package-portable.py');s=importlib.util.spec_from_file_location('portable',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);v={'schema':'workbench/portable-package-v1','platform':'win32-x64','files':[],'limitations':[]};m.mark_office_trial(v);print(json.dumps(v))";
  const result=await exec('python',['-B','-c',source],{cwd:root,timeout:10000,windowsHide:true});
  const manifest=JSON.parse(result.stdout);assert.equal(isOfficeTrial(manifest),true);
  assert.match(manifest.limitations[0],/conversion, rendering/);
});

test('trial skips exactly the two missing optional engines while every other dependency remains required',()=>temporary(async app=>{
  const first=await scope(app,'harness-probe'),second=await scope(app,'workbench/native');
  await assert.rejects(verify(first.root,app),error=>error.code==='ENOENT');
  await fs.writeFile(path.join(app,'portable-manifest.json'),JSON.stringify(trial()));
  for(const item of [first,second]){
    const result=await verify(item.root,app);
    assert.equal(result.status,'LOCKED_DEPENDENCIES_PRESENT_WITH_DECLARED_OMISSION');
    assert.equal(result.checked,1);assert.equal(result.declared_omissions.length,1);
  }
  await fs.unlink(path.join(first.root,first.required,'package.json'));
  await assert.rejects(verify(first.root,app),error=>error.code==='ENOENT');
}));

test('trial refuses an unexpected engine and unexpected lock identity',()=>temporary(async app=>{
  const item=await scope(app,'harness-probe');
  await fs.writeFile(path.join(app,'portable-manifest.json'),JSON.stringify(trial()));
  await fs.mkdir(path.join(item.root,engine),{recursive:true});
  await assert.rejects(verify(item.root,app),/RUNTIME_OFFICE_TRIAL_UNEXPECTED_ENGINE/);
  await fs.rmdir(path.join(item.root,engine));
  item.lock.packages[engine].optional=false;
  await fs.writeFile(path.join(item.root,'package-lock.json'),JSON.stringify(item.lock));
  await assert.rejects(verify(item.root,app),/RUNTIME_OFFICE_TRIAL_LOCK_MISMATCH/);
}));

test('builder removes only the explicitly named engines and adds a visible trial notice',()=>temporary(async app=>{
  const source=`import importlib.util,sys,json\nfrom pathlib import Path\np=Path('workbench/scripts/package-portable.py');s=importlib.util.spec_from_file_location('portable',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\na=Path(sys.argv[1]);name=m.OFFICE_ENGINE_PACKAGE\nfor rel,v in m.OFFICE_ENGINE_VERSIONS.items():\n base=a/'source'/rel;engine=base/name;other=base/'node_modules/required';engine.mkdir(parents=True);other.mkdir(parents=True)\n (engine/'package.json').write_text(json.dumps({'version':v}),encoding='utf-8');(engine/'large.dat').write_bytes(b'synthetic')\n (other/'package.json').write_text(json.dumps({'version':'1.0.0'}),encoding='utf-8')\n (base/'package-lock.json').write_text(json.dumps({'packages':{name:{'version':v,'optional':True,'os':['win32'],'cpu':['x64']},'node_modules/required':{'version':'1.0.0'}}}),encoding='utf-8')\n m.copy_dependencies(a/'trial',a/'source',rel,without_libreoffice=True)\n assert not (a/'trial'/rel/name).exists() and (a/'trial'/rel/'node_modules/required/package.json').is_file()\n m.copy_dependencies(a/'full',a/'source',rel)\n assert (a/'full'/rel/name/'large.dat').is_file()\ncontent={'试用说明.md':b'original'};m.add_office_trial_notice(content)\nassert content['试用说明.md'].startswith(b'original')\nassert 'Office 文档转 PDF' in content['使用前请读-无Office引擎试验说明.txt'].decode('utf-8-sig')\nprint('OFFICE_TRIAL_BUILDER_OK')`;
  const result=await exec('python',['-X','utf8','-B','-c',source,app],{cwd:root,timeout:30000,windowsHide:true});
  assert.match(result.stdout,/OFFICE_TRIAL_BUILDER_OK/);
}));
