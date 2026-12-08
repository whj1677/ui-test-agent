import {designFields} from '../web-v2/case-content-view.js';
import {manualCheckFields} from '../web-v2/manual-check-plan.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source=await fs.readFile(new URL('../web-v2/app.js',import.meta.url),'utf8');
const goStart=source.indexOf('function go(hash, force = false)'),goEnd=source.indexOf("window.addEventListener('beforeunload'",goStart);
const editStart=source.indexOf('function openCaseEdit('),editEnd=source.indexOf('const BUILD_TERMINAL',editStart);
assert.ok(goStart>=0&&goEnd>goStart&&editStart>=0&&editEnd>editStart);
const code=source.slice(goStart,goEnd)+source.slice(editStart,editEnd);

function setup(acceptDiscard=true) {
  const listeners={},submit={disabled:false};
  const form={addEventListener:(event,fn)=>{listeners[`form:${event}`]=fn;},querySelector:()=>submit};
  const cancel={addEventListener:(event,fn)=>{listeners[`cancel:${event}`]=fn;}};
  const add={addEventListener(){}};
  const row={querySelector:selector=>({value:({'[data-action]':'查看页面','[data-expected]':'页面可见','[data-verification-mode]':'MIXED','[data-manual-expected]':'现场检查灯光'})[selector]})};
  const document={querySelector:selector=>({'#case-edit-form':form,'#cancel-edit':cancel,'#add-step':add})[selector],querySelectorAll:selector=>selector==='.edit-step'?[row]:[]};
  const returnPath='#/projects/p/automation?test_type=all&selected=case-a%2Ccase-b&page=2';
  const q=new URLSearchParams({tab:'content',return:returnPath,selected:'case-a,case-b',run_id:'old-run',native_run:'old-native',batch_id:'old-batch',script_task:'old-script',candidate:'7'});
  const original=`#/projects/p/cases/case-a?${q}`;
  const location={hash:original},state={editing:null,environmentDirty:false,project:null,caseVersion:null};
  const content={external_id:'A',title:'合成用例',case_type:null,status:'PENDING_CONFIRMATION',steps:[{order:1,action:'查看页面',expected:'页面可见'}]};
  const version={version:1,content},item={case_id:'case-a',external_id:'A',current_version:1};
  let confirms=0,renders=0,saved;
  const context=vm.createContext({manualCheckFields,designFields,document,location,state,URLSearchParams,structuredClone,encodeURIComponent,
    route:()=>({query:q}),isDirty:()=>Boolean(state.editing?.dirty),confirm:()=>{confirms++;return acceptDiscard;},render:()=>{renders++;},
    setBreadcrumb(){},showPage(){},esc:value=>String(value??''),toast(){},mutate:async(_path,input)=>{saved=input;return {revision:2};},jsonOptions:value=>value,
    FormData:class{get(key){return ({external_id:'A',title:'合成用例',module:'',status:'PENDING_CONFIRMATION',preconditions:'',test_data:'',case_type:'UI'})[key];}}});
  vm.runInContext(code,context);
  context.openCaseEdit({project_id:'p',revision:1,name:'合成项目'},item,version);
  return {listeners,location,state,returnPath,original,get confirms(){return confirms;},get renders(){return renders;},get saved(){return saved;}};
}

test('cancel keeps the original return and selection while respecting unsaved changes',()=>{
  const reject=setup(false);reject.listeners['form:input']();reject.listeners['cancel:click']();
  assert.equal(reject.confirms,1);assert.ok(reject.state.editing);assert.equal(reject.location.hash,reject.original);
  const accept=setup(true);accept.listeners['form:input']();accept.listeners['cancel:click']();
  assert.equal(accept.confirms,1);assert.equal(accept.state.editing,null);assert.equal(accept.location.hash,accept.original);assert.equal(accept.renders,1);
});

test('saving a new version preserves navigation context but clears stale execution identities',async()=>{
  const env=setup();await env.listeners['form:submit']({preventDefault(){}});
  const q=new URLSearchParams(env.location.hash.split('?')[1]);
  assert.equal(q.get('version'),'2');assert.equal(q.get('tab'),'content');assert.equal(q.get('return'),env.returnPath);assert.equal(q.get('selected'),'case-a,case-b');
  for(const key of ['run_id','native_run','batch_id','script_task','candidate'])assert.equal(q.has(key),false,key);
  assert.equal(env.state.editing,null);
  assert.equal(env.saved.content.steps[0].verification_mode,'MIXED');
  assert.equal(env.saved.content.steps[0].manual_expected,'现场检查灯光');
});
