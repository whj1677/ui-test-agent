// A custom property also works through the host's inline "all:initial!important".
export const hideActionHighlight = '[data-workbench-action-highlight]{--wb-capture-opacity:0!important}';

// Draw on a separate layer without reading field values or changing the target.
export function installActionHighlight() {
  const key = Symbol.for('workbench.action-highlight.v1');
  if (window[key]?.document === document) { window[key].mount(); return; }
  const state = { host: null, ring: null, target: null, timer: null, frame: null, lastAction: -Infinity, others: [], step:null, hud:null };

  function mount() {
    if (state.host && !state.host.isConnected) { hide(); state.host = null; state.ring = null; }
    if (state.host || !document.documentElement) return Boolean(state.host);
    const host = document.createElement('workbench-action-highlight');
    host.setAttribute('data-workbench-action-highlight', '');
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('inert', '');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;opacity:var(--wb-capture-opacity,1)!important;' +
      'z-index:2147483647!important;pointer-events:none!important;user-select:none!important;';
    const shadow = host.attachShadow({ mode: 'closed' });
    // Keep the recorder's fixed styles in its own shadow root. An inline
    // <style> element is rejected on targets that allow only same-origin CSS.
    const styles = new CSSStyleSheet();
    styles.replaceSync(':host{pointer-events:none!important}*{box-sizing:border-box;pointer-events:none!important}' +
      '.ring{position:fixed;display:none;border:4px solid #778899;border-radius:8px;' +
      'box-shadow:0 0 0 3px rgba(255,255,255,.9);transition:none}' +
      '.ring.prepare{border:2px dotted #789}.ring.click,.ring.input,.ring.select{border:4px dashed #1565c0;border-radius:3px}' +
      '.ring.passed{border-color:#087264;box-shadow:0 0 0 2px white,0 0 0 4px #087264}.ring.failed{border-color:#bb2938;' +
      'box-shadow:0 0 0 2px white,0 0 0 5px #e12436,0 0 0 100vmax rgba(13,25,39,.3)}' +
      '.ring::after{position:absolute;bottom:calc(100% + 10px);left:0;' +
      'white-space:nowrap;padding:3px 8px;border-radius:3px;color:white;font:700 15px/1.4 sans-serif}' +
      '.ring.click::after{content:"↗ 点击";background:#124f95}.ring.input::after{content:"✎ 输入";background:#124f95}.ring.select::after{content:"▾ 选择";background:#124f95}' +
      '.ring.passed::after{content:"✓ 断言通过";background:#066456}.ring.failed::after{content:"× 断言失败";background:#a71327}.ring.secondary::after{display:none}' +
      '.ring.label-below::after{bottom:auto;top:calc(100% + 10px)}.ring.label-right::after{left:auto;right:0}' +
      '.step{position:fixed;left:14px;right:14px;bottom:14px;display:none;padding:12px 16px;background:#102c3bf5;color:#fff;border:1px solid #b2c6cd;border-radius:8px;font:15px/1.55 "Microsoft YaHei",sans-serif;box-shadow:0 3px 18px #0004}' +
      '.step.top{bottom:auto;top:14px}.step-title{font-weight:700;font-size:17px}.step-expected{margin-top:3px;color:#e5eef0;overflow-wrap:anywhere}.step-status{margin-top:5px;color:#ffe19a;font-weight:700}.step-status.passed{color:#8cf1ca}.step-status.failed{color:#ffb4b4}');
    shadow.adoptedStyleSheets = [styles];
    const ring = document.createElement('div');
    ring.className = 'ring';
    const hud=document.createElement('div');hud.className='step';
    for(const cls of ['step-title','step-expected','step-status']){const line=document.createElement('div');line.className=cls;hud.append(line);}
    shadow.append(ring, hud);
    document.documentElement.appendChild(host);
    state.host = host; state.ring = ring;state.hud=hud;paintStep();
    for(const type of ['pointerover','focusin','pointerdown','click','input','change'])document.addEventListener(type,onAction,true);
    return true;
  }

  function hide() {
    clearTimeout(state.timer);
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    state.frame = null;
    if (state.ring) state.ring.style.display = 'none';
    state.target = null;
    for (const {ring} of state.others) ring.remove();
    state.others = [];
  }

  function track() {
    state.frame = null;
    if (!state.target) return;
    if (!state.host?.isConnected) { hide(); return; }
    state.ring.style.display = position(state.target) ? 'block' : 'none';
    for (const {target, ring} of state.others) ring.style.display = position(target, ring) ? 'block' : 'none';
    state.frame = requestAnimationFrame(track);
  }

  function position(target, ring=state.ring) {
    if (!target?.isConnected || !ring) return false;
    const rect = target.getBoundingClientRect();
    const style = getComputedStyle(target);
    if (rect.width < 2 || rect.height < 2 || rect.bottom <= 0 || rect.right <= 0 ||
        rect.top >= innerHeight || rect.left >= innerWidth || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    ring.style.left = `${Math.max(0, rect.left - 3)}px`;
    ring.style.top = `${Math.max(0, rect.top - 3)}px`;
    ring.style.width = `${Math.max(2, rect.width + 6)}px`;
    ring.style.height = `${Math.max(2, rect.height + 6)}px`;
    ring.classList.toggle('label-below', rect.top < 42);
    ring.classList.toggle('label-right', rect.left + rect.width / 2 > innerWidth / 2);
    if(state.hud && state.step)state.hud.classList.toggle('top',rect.bottom>innerHeight-state.hud.offsetHeight-28);
    return true;
  }

  function element(event) {
    const node = event.target;
    if (!node || node.nodeType !== 1 || state.host?.contains(node)) return null;
    return node;
  }

  function show(target, kind) {
    if (!target || !mount()) return false;
    if(kind==='prepare' && state.step)return false;
    if (kind==='prepare' && state.target) return false;
    hide();
    state.ring.className = `ring ${kind}`;
    if (!position(target)) return false;
    state.target = target;
    state.ring.style.display = 'block';
    if (['click','input','select'].includes(kind)) {
      state.lastAction = performance.now();
      if(state.step){state.step.status='操作中';state.step.verdict='running';paintStep();}
    }
    clearTimeout(state.timer);
    const duration = kind === 'failed' ? 1800 : kind === 'prepare' ? 250 : 1000;
    state.timer = setTimeout(()=>{if(kind!=='failed' || state.step?.verdict!=='failed')hide();},duration);
    if (state.frame === null) state.frame = requestAnimationFrame(track);
    return true;
  }

  function interactive(node) {
    return node.closest('button,a,input,select,textarea,[role="button"],[role="option"],[role="combobox"],[contenteditable="true"],[tabindex]');
  }
  function onAction(event) {
    const node=element(event);
    if(!node)return;
    if(event.type==='focusin' || event.type==='pointerover')show(interactive(node),'prepare');
    else if(event.type==='click' || event.type==='pointerdown' && event.button===0)show(interactive(node)||node,'click');
    else if(event.type==='input' || event.type==='change' && node.tagName==='SELECT')show(node,node.tagName==='SELECT'?'select':'input');
  }

  function assertion(targets, failed) {
    const kind=failed?'failed':'passed';
    let count=0;
    for (const target of Array.isArray(targets)?targets:[targets]) {
      if (!count) { if (show(target,kind)) count++; continue; }
      const ring=document.createElement('div');
      ring.className='ring secondary '+kind;
      if (!position(target,ring)) continue;
      ring.style.display='block';
      state.ring.after(ring);
      state.others.push({target,ring}); count++;
    }
    return count;
  }
  function paintStep(){
    if(!state.hud || !state.step)return;
    const {order,total,action,expected,status='执行中',verdict='running'}=state.step;
    state.hud.style.display='block';
    state.hud.children[0].textContent=`步骤 ${order} / ${total}　${action}`;
    state.hud.children[1].textContent=`预期：${expected || '未提供'}`;
    state.hud.children[2].textContent=status;
    state.hud.children[2].className='step-status '+verdict;
  }
  Object.defineProperty(window, key, { value: { document, mount, assertion,
    step(value){if(state.step?.order!==value.order || value.verdict==='running' && (state.ring?.classList.contains('passed') || state.ring?.classList.contains('failed')))hide();state.step=value;mount();paintStep();},
    actionRemaining() { return Math.max(0,600-(performance.now()-state.lastAction)); }
  }, configurable: true });
  if (!mount()) document.addEventListener('DOMContentLoaded', mount, { once: true });
  // document.open() replaces the root and removes document listeners without
  // creating a new window (including Playwright setContent). Reattach once.
  new MutationObserver(()=>{if(!state.host?.isConnected)mount();}).observe(document,{childList:true});
}
