import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const applicationRoot=path.resolve(fileURLToPath(new URL('../..',import.meta.url)));
const engine='node_modules/@deepseek-ai/libreoffice-kit-win32-x64';
const omissions=Object.freeze([
  `harness-probe/${engine}`,
  `workbench/native/${engine}`,
]);
const versions=Object.freeze({'harness-probe':'0.0.1','workbench/native':'0.1.5'});
const applicable=(values,target)=>!values?.length || (!values.includes('!'+target) && (!values.some(v=>!v.startsWith('!')) || values.includes(target)));

// Only the explicit, narrow trial profile may omit these two optional engines.
export function isOfficeTrial(manifest) {
  if(!manifest || !Object.hasOwn(manifest,'office_capability'))return false;
  const value=manifest.office_capability;
  if(manifest.schema!=='workbench/portable-package-v1'||manifest.platform!=='win32-x64'||
    !Array.isArray(manifest.files)||!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).sort().join(',')!=='mode,omitted_packages,schema'||
    value.schema!=='workbench/office-engine-trial-v1'||value.mode!=='python-docx-xlsx'||
    !Array.isArray(value.omitted_packages)||value.omitted_packages.length!==omissions.length||
    value.omitted_packages.some((item,index)=>item!==omissions[index])||
    manifest.files.some(item=>typeof item?.path==='string'&&omissions.some(name=>item.path===name||item.path.startsWith(name+'/')))) {
    throw Error('RUNTIME_OFFICE_TRIAL_PROFILE_INVALID');
  }
  return true;
}

export async function verifyDependencyScope(root,{appRoot=applicationRoot,platform=process.platform,arch=process.arch}={}) {
  root=path.resolve(root);appRoot=path.resolve(appRoot);
  const manifestPath=path.join(appRoot,'portable-manifest.json');
  let manifest;
  try {manifest=JSON.parse(await fs.readFile(manifestPath,'utf8'));}
  catch(error) {if(error.code!=='ENOENT')throw error;}
  const trial=isOfficeTrial(manifest);
  const relative=path.relative(appRoot,root).split(path.sep).join('/')||'.';
  const lock=JSON.parse(await fs.readFile(path.join(root,'package-lock.json'),'utf8'));
  let checked=0,skipped=0;
  for(const [name,item] of Object.entries(lock.packages)) {
    if(!name.startsWith('node_modules/')||item.dev)continue;
    if(!applicable(item.os,platform)||!applicable(item.cpu,arch))continue;
    // The Windows Sharp binary replaces the FreeBSD/WebContainers WASM branch.
    if (platform === 'win32' && arch === 'x64' && item.optional && lock.packages['node_modules/@img/sharp-win32-x64']
        && ['node_modules/@img/sharp-wasm32', 'node_modules/@emnapi/runtime'].includes(name)) continue;
    const omittedName=`${relative}/${name}`;
    if(trial&&omissions.includes(omittedName)) {
      if(item.optional!==true||item.version!==versions[relative]||
        JSON.stringify(item.os)!=='["win32"]'||JSON.stringify(item.cpu)!=='["x64"]')throw Error('RUNTIME_OFFICE_TRIAL_LOCK_MISMATCH');
      const exists=await fs.lstat(path.join(root,name)).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
      if(exists)throw Error('RUNTIME_OFFICE_TRIAL_UNEXPECTED_ENGINE');
      skipped++;
      continue;
    }
    const installed=JSON.parse(await fs.readFile(path.join(root,name,'package.json'),'utf8'));
    const expected=item.link?lock.packages[item.resolved]?.version:item.version;
    if(!expected||installed.version!==expected)throw Error('DEPENDENCY_VERSION_MISMATCH:'+name);
    checked++;
  }
  if(trial&&Object.hasOwn(versions,relative)&&platform==='win32'&&arch==='x64'&&skipped!==1)throw Error('RUNTIME_OFFICE_TRIAL_LOCK_MISMATCH');
  return {status:skipped?'LOCKED_DEPENDENCIES_PRESENT_WITH_DECLARED_OMISSION':'LOCKED_DEPENDENCIES_PRESENT',checked,...(skipped?{declared_omissions:[`${relative}/${engine}`]}:{})};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  verifyDependencyScope(process.argv[2]).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
