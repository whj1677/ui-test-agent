import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import playwrightUtils from 'playwright-core/lib/utilsBundle';
import { types } from 'node:util';
import { hideActionHighlight } from '../build/action-highlight.mjs';
import { continuousRecordingKey } from './continuous-recording.mjs';

const matchers = new Set(['toHaveText', 'toContainText', 'toHaveClass', 'toBeVisible', 'toBeHidden', 'toBeEnabled', 'toBeDisabled']);
export function targetCaptureToken(matcher, flags, owner) {
  return owner && matchers.has(matcher) && !flags.resolves && !flags.rejects ? randomUUID() : null;
}

// Record the target on its own page so switching tenants cannot mix videos.
// A recording failure must not change the outcome of the original matcher.
export async function recordMarkedTarget(locator, token, clipPath, failed) {
  const page=locator.page();
  let recording=false, marked=null, published=false;
  try {
    if (clipPath && page.video() && page.screencast && !page[continuousRecordingKey]) {
      const size=page.viewportSize() || await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      try { await page.screencast.start({path:clipPath+'.pending',size,quality:100}); recording=true; } catch { /* Full recording can still show the mark. */ }
    }
    marked=await locator.evaluateAll((nodes,{token,failed})=>{
      if (!nodes.length || !nodes.every(el=>el.isConnected && el[Symbol.for('workbench.observed-assertion-target')]===token)) return null;
      const win=nodes[0].ownerDocument.defaultView;
      if(!win[Symbol.for('workbench.action-highlight.v1')]?.assertion(nodes,failed))return null;
      // Frame-local rectangles cannot position a magnifier on a top-level video.
      if(nodes.length!==1 || win!==win.top)return {};
      const {x,y,width,height}=nodes[0].getBoundingClientRect();
      return {viewport_rect:{x,y,width,height,viewport_width:win.innerWidth,viewport_height:win.innerHeight}};
    },{token,failed});
    if(marked)await new Promise(resolve=>setTimeout(resolve,failed?1500:850));
  } finally {
    if(recording){
      try {
        await page.screencast.stop();
        if(marked && (await fs.stat(clipPath+'.pending')).size>0){
          await fs.rename(clipPath+'.pending',clipPath); published=true;
        }
      } finally { await fs.rm(clipPath+'.pending',{force:true}).catch(()=>{}); }
    }
  }
  return published?marked:null;
}

// Fixed to the very DOM node observed after the matcher. Restrict captures to
// fully visible text leaves and buttons containing only plain text spans. The screenshot stylesheet removes other
// content, generated content and background images from the cropped pixels.
export async function captureAssertionTarget(locator, token, clipPath) {
  if (!token || !locator || types.isProxy(locator)) return null;
  const prototype = Object.getPrototypeOf(locator);
  const getHandle = Object.getOwnPropertyDescriptor(prototype || {}, 'elementHandle')?.value;
  const describe = Object.getOwnPropertyDescriptor(prototype || {}, 'toString')?.value;
  if (typeof getHandle !== 'function' || typeof describe !== 'function' ||
      /password|passwd|secret|token|cookie|authorization|api.?key|credential|session|密码|密钥|令牌/i.test(describe.call(locator))) return null;
  const marker = 'data-wb-capture-' + token;
  let handle, expired = false, timer;
  const capture = async () => {
    try {
      handle = await getHandle.call(locator, {timeout: 350});
      const verify = (el, {token, marker, mark}) => {
        if (el[Symbol.for('workbench.observed-assertion-target')] !== token ||
            !el.isConnected || el.getRootNode() !== document || window !== window.top ||
            !/^(BUTTON|A|SPAN|DIV|P|TD|TH|LABEL|H[1-6]|LI|STRONG|SMALL|B)$/.test(el.tagName) ||
            el.isContentEditable || el.shadowRoot) return false;
        const sensitive = /password|passwd|secret|token|cookie|authorization|api.?key|credential|session|bearer\s|密码|密钥|令牌/i;
        const text = (el.textContent || '').trim();
        if (!text || text.length > 256 || sensitive.test(text)) return false;
        const unsafe = n => sensitive.test([n.id, n.className, ...n.getAttributeNames(), n.getAttribute('name'),
          n.getAttribute('aria-label'), n.getAttribute('autocomplete')].join(' ')) || getComputedStyle(n).opacity === '0';
        if (el.childElementCount && (el.tagName !== 'BUTTON' || [...el.children].some(n =>
            n.tagName !== 'SPAN' || n.childElementCount || n.shadowRoot || n.isContentEditable || unsafe(n) ||
            getComputedStyle(n).visibility !== 'visible' || !n.getClientRects().length))) return false;
        for (let n = el; n; n = n.parentElement) if (unsafe(n)) return false;
        const r = el.getBoundingClientRect();
        const viewport_rect = {x:r.x, y:r.y, width:r.width, height:r.height, viewport_width:innerWidth, viewport_height:innerHeight};
        if (!Object.values(viewport_rect).every(Number.isFinite) || r.width < 5 || r.height < 5 || r.width > 1200 || r.height > 320 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight ||
            !el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))) return false;
        if (mark) el.setAttribute(marker, '');
        return {text, viewport_rect};
      };
      if (expired) return null;
      const before = await handle.evaluate(verify, {token, marker, mark:true});
      if (!before || expired) return null;
      const targetStyle = '[' + marker + '],[' + marker + ']>span{visibility:visible!important;background:#fff!important;color:#161616!important;' +
        'border-image:none!important;text-shadow:none!important}[' + marker + ']>span{box-shadow:none!important}' +
        '[' + marker + ']{box-shadow:inset 0 0 0 4px #bb2938!important}';
      const privacyStyle = '*{visibility:hidden!important;color:transparent!important;-webkit-text-fill-color:transparent!important;' +
        'background-image:none!important;border-image:none!important;text-shadow:none!important;list-style-image:none!important;' +
        'filter:none!important;backdrop-filter:none!important}*::before,*::after,*::marker{content:none!important}' +
        'html,body,main,header,footer,aside,nav,section,article,form,table,thead,tbody,tr,td,th,div{' +
        'visibility:visible!important}input,textarea,select,[contenteditable],iframe,canvas,img,svg,video,object,embed,' +
        hideActionHighlight +
        '[' + marker + '],[' + marker + ']>span{-webkit-text-fill-color:#161616!important}' + targetStyle;
      const page = locator.page();
      const viewportPng = await page.screenshot({type:'png', scale:'css', timeout:800, style:privacyStyle});
      const after = await handle.evaluate(verify, {token, marker, mark:false});
      if (expired || !after || before.text !== after.text) return null;
      const rect = before.viewport_rect;
      const stable = Object.keys(rect).every(key => rect[key] === after.viewport_rect[key]);
      if (!stable) {
        const png = await handle.screenshot({type:'png', scale:'css', timeout:450, style:privacyStyle});
        const last = await handle.evaluate(verify, {token, marker, mark:false});
        return !expired && last?.text === before.text ? {png} : null;
      }
      const {PNG} = playwrightUtils;
      const frame = PNG.sync.read(viewportPng);
      if (frame.width !== rect.viewport_width || frame.height !== rect.viewport_height) return null;
      const x = Math.floor(rect.x), y = Math.floor(rect.y);
      const crop = new PNG({width:Math.ceil(rect.x+rect.width)-x, height:Math.ceil(rect.y+rect.height)-y});
      PNG.bitblt(frame, crop, x, y, crop.width, crop.height, 0, 0);
      let redPixels = 0;
      for (let i=0;i<crop.data.length;i+=4) {
        if (crop.data[i]===187 && crop.data[i+1]===41 && crop.data[i+2]===56) redPixels++;
      }
      if (redPixels < 12) return null;
      // Repaint on the live page after the screenshot stylesheet is removed.
      await handle.evaluate(el => el.ownerDocument.defaultView[Symbol.for('workbench.action-highlight.v1')]?.assertion(el,true));
      return {png:PNG.sync.write(crop), viewportPng, viewport_rect:rect};
    } catch { return null; }
    finally {
      if (handle) {
        await handle.evaluate((el, marker) => el.removeAttribute(marker), marker).catch(() => {});
        await handle.dispose().catch(() => {});
      }
    }
  };
  let result;
  try {
    result = await Promise.race([capture(), new Promise(resolve => {timer=setTimeout(() => {expired=true;resolve(null);}, 2200);})]);
  } finally { clearTimeout(timer); }
  // A hard assertion can close the page immediately. Keep its target legible
  // in the continuous WebM before the runner advances or tears down the page.
  if (result?.viewport_rect) {
    result.hasClip=Boolean(await recordMarkedTarget(locator,token,clipPath,true).catch(()=>null));
  }
  return result;
}
