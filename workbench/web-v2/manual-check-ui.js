import { describeError, renderErrorBox } from './error-messages.js';
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={READY:'已准备',PASSED:'符合预期',FAILED:'不符合预期',UNABLE:'无法确认',TIMED_OUT:'等待超时',CANCELLED:'已取消',INTERRUPTED:'服务中断',WAITING:'等待确认'};
export function manualStepSummary(step,run){
  const checks=(run.manual_checks||[]).filter(c=>c.order===step.order);
  if(!checks.length)return '';
  const automatic=(step.assertions||[]).filter(a=>a.verification_source!=='MANUAL');
  const last=checks.at(-1);
  return `<small class="manual-result-note">自动检查：${automatic.some(a=>a.status==='FAILED')?'失败':automatic.length?'通过':'未记录'}<br>人工观察：${esc(last.phase==='READY'&&last.status==='READY'?'尚未判定':labels[last.status]||'未完成')}</small>`;
}
export function manualRecordsHtml(project,row){
  if(!row.manual_checks?.length)return '';
  return `<section class="manual-records"><h4>人工观察记录</h4><p class="muted">由现场人员判断实物反馈；下方浏览器录像只证明软件操作。确认人是填写的姓名或工号。</p>${row.manual_checks.map(check=>`<details ${check.phase==='OBSERVE'?'open':''}><summary>第 ${esc(check.order)} 步 · ${check.phase==='READY'?'操作前准备':'实物反馈'} · ${esc(labels[check.status]||check.status)}</summary><dl><dt>预期</dt><dd>${esc(check.expected)}</dd><dt>实际观察</dt><dd>${esc(check.actual||'未取得人工观察')}</dd><dt>确认记录</dt><dd>${esc(check.actor||'无人提交')} · ${esc(check.finished_at?new Date(check.finished_at).toLocaleString('zh-CN'):'未完成')}</dd></dl>${(check.attachments||[]).map(a=>{
    const file=row.artifacts?.find(f=>f.relative_path===a.relative_path);
    return file?.url?.startsWith(`/api/case-library/projects/${encodeURIComponent(project.project_id)}/`)?`<a target="_blank" rel="noopener" href="${esc(file.url)}">现场附件：${esc(a.name)}</a>`:'';
  }).join(' ')}</details>`).join('')}</section>`;
}

export function manualCheckController(api){
  let current=null, key='', dismissed='', dialog=null, timer, retrying=false;
  const close=()=>{clearInterval(timer);dialog?.close();dialog?.remove();dialog=null;};
  function open(){
    if(!current)return;
    close();const check=current.check,ready=check.phase==='READY';
    dialog=document.createElement('dialog');dialog.id='manual-check-dialog';dialog.className='manual-check-dialog';
    dialog.innerHTML=`<form><header><div><p class="eyebrow">${ready?'操作前 · 准备观察':'操作后 · 人工断言'}</p><h2>${ready?'请先准备观察实物':'实物是否符合预期？'}</h2></div><button type="button" data-minimize class="button" aria-label="收起人工确认">收起</button></header><p>${esc(check.executed_external_id)} · 第 ${esc(check.order)} 步</p><dl><dt>${ready?'即将执行':'已执行的操作'}</dt><dd>${esc(check.action)}</dd><dt>请观察</dt><dd>${esc(check.expected)}</dd></dl><p class="notice warning">${ready?'确认准备后才会执行本步，请到设备旁准备观察。':'测试停在当前步骤，后续操作尚未执行。请依据现场实际反馈判断。'}</p><label class="field"><span>确认人（姓名或工号）</span><input name="actor" required maxlength="120" autocomplete="name"></label>${ready?'':`<label class="field"><span>实际观察（必填）</span><textarea name="actual" maxlength="4000" rows="3" required placeholder="例如：指示灯亮起；或现场无人，无法确认"></textarea></label><label class="field"><span>现场照片 / 视频（选填，最多3个、合计15MB）</span><input name="attachments" type="file" accept="image/png,image/jpeg,video/mp4,video/webm" multiple></label>`}<p class="muted" data-poll-retry role="status" ${retrying?'':'hidden'}>状态正在重试确认，已填内容已保留</p><p class="muted" data-deadline></p><div class="notice danger" data-error hidden></div><footer>${ready?'<button class="button primary" type="submit" value="READY">已准备，执行本步</button><button class="button" type="submit" value="UNABLE">无法准备，结束本例</button>':'<button class="button primary" type="submit" value="PASSED">符合预期</button><button class="button danger" type="submit" value="FAILED">不符合预期</button><button class="button" type="submit" value="UNABLE">无法确认</button>'}</footer></form>`;
    document.body.append(dialog);
    dialog.querySelector('[name=actor]').value=sessionStorage.getItem('manual-check-actor')||'';
    const update=()=>{if(dialog)dialog.querySelector('[data-deadline]').textContent=`剩余等待 ${Math.max(0,Math.ceil((Date.parse(check.deadline)-Date.now())/1000))} 秒 · 超时记为未完成，不会自动重复操作。`;};update();timer=setInterval(update,1000);
    dialog.querySelector('[data-minimize]').onclick=()=>{dismissed=key;close();};
    dialog.oncancel=()=>{dismissed=key;close();};
    dialog.querySelector('form').onsubmit=async event=>{
      event.preventDefault();const owner=current, origin=dialog, form=event.currentTarget,submitted=event.submitter.value;
      const actor=form.elements.actor.value.trim(),actual=ready?(submitted==='UNABLE'?'观察人员无法准备。':'观察人员已准备。'):form.elements.actual.value.trim();
      if(!actor||!actual)return;
      const buttons=[...form.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
      try{
        const files=[...(form.elements.attachments?.files||[])];
        if(files.length>3||files.reduce((n,f)=>n+f.size,0)>15*1024*1024)throw Error('最多上传3个附件，合计不得超过15MB。');
        const attachments=await Promise.all(files.map(file=>new Promise((resolve,reject)=>{
          const reader=new FileReader();reader.onload=()=>resolve({name:file.name,mime:file.type,base64:String(reader.result).split(',')[1]});reader.onerror=()=>reject(Error('附件读取失败'));reader.readAsDataURL(file);
        })));
        if(dialog!==origin)return;
        await api(`/api/case-library/projects/${encodeURIComponent(owner.projectId)}/native-dsh/tasks/${encodeURIComponent(owner.taskId)}/manual-checks/${check.id}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:submitted,actor,actual,attachments})});
        if(dialog!==origin)return;
        sessionStorage.setItem('manual-check-actor',actor);dismissed=key;close();
        window.dispatchEvent(new Event('workbench-manual-check-settled'));
      }catch(error){if(dialog===origin){const notice=dialog.querySelector('[data-error]');notice.hidden=false;renderErrorBox(notice, error, { message: `未提交成功：${describeError(error)} 请核对当前状态；不会重发设备操作。` });buttons.forEach(b=>b.disabled=false);}}
    };
    dialog.showModal();
  }
  return {open,update(task, pollFailed=false){
    retrying=pollFailed;
    if(dialog)dialog.querySelector('[data-poll-retry]').hidden=!pollFailed;
    if(pollFailed)return Boolean(current);
    const check=task?.manual_checks?.findLast(c=>c.status==='WAITING');
    if(!check){current=null;key='';close();return false;}
    current={projectId:task.project_id||check.project_id,taskId:task.id||task.task_id,check};
    const next=check.id;if(next!==key){key=next;if(dismissed!==key)open();}
    return true;
  }};
}
