import {types} from 'node:util';
import {randomUUID} from 'node:crypto';
import {structuredAssertion} from '../build/step-observer.mjs';

const supported=new Set(['toHaveText','toContainText','toHaveValue','toHaveClass','toHaveCount','toHaveAttribute','toHaveURL','toBeVisible','toBeHidden','toBeEnabled','toBeDisabled']);
const visualOnly=new Set(['toBeAttached','toBeChecked','toBeEditable','toBeEmpty','toBeFocused','toBeInViewport','toHaveAccessibleName','toHaveAccessibleDescription','toHaveRole','toHaveCSS','toHaveId','toHaveValues','toContainClass','toHaveAccessibleErrorMessage']);
// Only state attributes with bounded, non-secret values are captured. Other
// attributes (especially href, value and data-*) may contain credentials.
const safeAttributes=new Set(['aria-expanded','aria-pressed','aria-checked','aria-selected','aria-disabled','aria-hidden','aria-current','disabled','readonly','required','checked','selected']);
export function safeAttributeName(name){ return typeof name==='string'&&safeAttributes.has(name.toLowerCase()); }
export function safeAttributeExpected(name,value){
  if(typeof name!=='string'||typeof value!=='string')return false;
  const attribute=name.toLowerCase();if(!safeAttributeName(attribute))return false;
  return (attribute.startsWith('aria-')?['true','false','mixed','undefined','page','step','location','date','time']:['',attribute]).includes(value.toLowerCase());
}
export function safeUrlExpected(value){
  if(typeof value!=='string')return false;
  let url;try{url=new URL(value);}catch{return false;}
  const secret=/password|passwd|secret|token|cookie|authorization|api.?key|credential|session/i;
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash&&!secret.test(url.hostname+url.pathname)&&
    /^\/(?:[a-zA-Z][a-zA-Z_-]{0,30}\/?)*$/.test(url.pathname)&&url.hostname.split('.').every(part=>part.length<=32);
}
function method(object,name){
  if(!object || types.isProxy(object))return null;
  for(let p=object,n=0;p && n++<8;p=Object.getPrototypeOf(p)){
    const d=Object.getOwnPropertyDescriptor(p,name);
    if(d)return typeof d.value==='function'?d.value:null;
  }
  return null;
}

// Public, read-only Locator calls after the original matcher settles. This is
// a separately timestamped DOM observation, never a replacement matcher result.
export async function observeLocatorActual(locator,matcher,args,flags={},highlight=null){
  if((!supported.has(matcher) && !(highlight && visualOnly.has(matcher))) || flags.resolves || flags.rejects)return null;
  const attribute=matcher==='toHaveAttribute' && typeof args[0]==='string' ? args[0].toLowerCase() : null;
  if(matcher==='toHaveAttribute' && !safeAttributes.has(attribute))return {reason:'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED'};
  if(matcher==='toHaveURL'){
    const getLocator=method(locator,'locator');
    if(!getLocator)return null;
    try { locator=getLocator.call(locator,'html'); } catch { return {reason:'LOCATOR_OBSERVATION_UNAVAILABLE'}; }
  }
  const evaluateAll=method(locator,'evaluateAll'),toString=method(locator,'toString');
  if(!evaluateAll)return null;
  const started_at=new Date().toISOString();
  const markToken=highlight && (highlight.captureToken || randomUUID());
  let timer, pendingMs=0;
  try{
    const read=async()=>{
      const data=await evaluateAll.call(locator,(nodes,options)=>{
        const el=nodes[0];
        const sensitive=nodes.some(n=>n.matches?.('input[type=password]') || /password|passwd|secret|token|cookie|authorization|api.?key|credential/i.test(`${n.getAttribute?.('name')||''} ${n.id||''}`));
        if(sensitive)return {sensitive:true};
        const labels=el?.labels?Array.from(el.labels).map(n=>n.textContent.trim()).join(' / '):'';
        const label=el?.getAttribute?.('aria-label') || labels || el?.closest?.('section,form')?.querySelector?.('h2,h3')?.textContent?.trim() || el?.tagName?.toLowerCase() || '页面元素';
        let highlighted=false, wait=0;
        if (el && (nodes.length===1 || options.matcher==='toHaveCount' || options.array) && options.highlight && options.matcher!=='toHaveURL') {
          try {
            const overlay=el.ownerDocument.defaultView?.[Symbol.for('workbench.action-highlight.v1')];
            for(const node of nodes)node[Symbol.for('workbench.observed-assertion-target')] = options.markToken;
            wait=overlay?.actionRemaining?.() || 0;
            if(!wait)highlighted=Boolean(overlay?.assertion(nodes,options.highlight.failed));
          }
          catch { /* A visual annotation is optional; keep collecting the actual value. */ }
        }
        if (options.highlight?.only || options.visualOnly) return {highlighted,wait};
        let actual;
        if(options.matcher==='toHaveURL'){
          // Never return a URL containing credentials, query/fragment, opaque
          // identifiers or secret-bearing path/host names to the observer.
          let url;try{url=new URL(el?.ownerDocument?.location?.href);}catch{return {unsafe_url:true};}
          const secret=/password|passwd|secret|token|cookie|authorization|api.?key|credential|session/i;
          if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||secret.test(url.hostname+url.pathname)||
            !/^\/(?:[a-zA-Z][a-zA-Z_-]{0,30}\/?)*$/.test(url.pathname)||url.hostname.split('.').some(part=>part.length>32))return {unsafe_url:true};
          actual=url.href;
        }else if(options.matcher==='toHaveText'||options.matcher==='toContainText'){
          const values=nodes.map(n=>options.innerText?n.innerText:n.textContent);
          actual=options.array?values:values.length===1?values[0]:values;
        }else if(options.matcher==='toHaveValue')actual=nodes.length===1&&'value' in el?el.value:undefined;
        else if(options.matcher==='toHaveAttribute'){
          if(nodes.length===1){
            const value=el.getAttribute(options.attribute);
            const aria=options.attribute.startsWith('aria-');
            const allowed=aria?['true','false','mixed','undefined','page','step','location','date','time']:['',options.attribute];
            if(value!==null&&!allowed.includes(value.toLowerCase()))return {unsafe_attribute:true};
            actual=value;
          }
        }
        else if(options.matcher==='toHaveClass'){
          const values=nodes.map(n=>n.getAttribute('class')||'');actual=options.array?values:values.length===1?values[0]:values;
        }else if(options.matcher==='toHaveCount')actual=nodes.length;
        return {actual,highlighted,wait,label:label.slice(0,100),node_count:nodes.length,
          display_value:el?.tagName==='SELECT'?Array.from(el.selectedOptions).map(n=>n.textContent.trim()).join(' / '):null};
      },{matcher,attribute,array:Array.isArray(args[0]),innerText:Boolean(args[1]?.useInnerText),highlight,markToken,visualOnly:visualOnly.has(matcher)});
      pendingMs=data.wait || 0;
      if (highlight?.only) return {highlighted:data.highlighted};
      if(data.sensitive)return {reason:'SENSITIVE_LOCATOR_VALUE_NOT_CAPTURED'};
      if(visualOnly.has(matcher))return {highlighted:data.highlighted};
      if(data.unsafe_url)return {reason:'SENSITIVE_OR_UNSUPPORTED_URL_NOT_CAPTURED'};
      if(data.unsafe_attribute)return {reason:'SENSITIVE_OR_UNSUPPORTED_ATTRIBUTE_NOT_CAPTURED'};
      if(matcher==='toBeVisible'){
        const isVisible=method(locator,'isVisible');
        if(!isVisible)return null;
        data.actual=await isVisible.call(locator);
      }
      if(matcher==='toBeHidden'){
        const isHidden=method(locator,'isHidden');
        if(!isHidden)return null;
        data.actual=await isHidden.call(locator);
      }
      if(matcher==='toBeEnabled'||matcher==='toBeDisabled'){
        const isEnabled=method(locator,'isEnabled');if(!isEnabled)return null;
        const enabled=await isEnabled.call(locator);data.actual=matcher==='toBeDisabled'?!enabled:enabled;
      }
      const safe=structuredAssertion({matcherResult:{name:matcher,actual:data.actual}});
      if(!safe?.actual_complete)return {reason:'LOCATOR_VALUE_NOT_SAFE_OR_AVAILABLE'};
      const target=toString?toString.call(locator):'Locator';
      const safeTarget=/password|passwd|secret|token|cookie|authorization|api.?key|credential|session/i.test(String(target))?'敏感定位已隐藏':target;
      return {actual:safe.actual,value_source:'PLAYWRIGHT_LOCATOR_OBSERVATION',
        ...(highlight?.captureToken && data.highlighted?{highlighted:true}:{}),
        observed_at:new Date().toISOString(),observation_started_at:started_at,observation_phase:'AFTER_MATCHER',
        target:String(safeTarget).slice(0,300),target_label:data.label,node_count:data.node_count,
        ...(data.display_value?{display_value:data.display_value}:{})};
    };
    const observation=await Promise.race([read(),new Promise(resolve=>{timer=setTimeout(()=>resolve({reason:'LOCATOR_OBSERVATION_TIMEOUT'}),500);})]);
    clearTimeout(timer);
    // Read the value before holding the action frame. Only the paint is delayed.
    if(pendingMs>0 && !observation?.reason){
      await new Promise(resolve=>setTimeout(resolve,pendingMs));
      const paint=evaluateAll.call(locator,(nodes,{token,failed})=>{
        if(!nodes.length || !nodes.every(n=>n[Symbol.for('workbench.observed-assertion-target')]===token))return false;
        return Boolean(nodes[0].ownerDocument.defaultView?.[Symbol.for('workbench.action-highlight.v1')]?.assertion(nodes,failed));
      },{token:markToken,failed:highlight.failed});
      const drawn=await Promise.race([paint.catch(()=>false),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),350);})]);
      if(observation && highlight.captureToken && drawn)observation.highlighted=true;
    }
    return observation;
  }catch{return {reason:'LOCATOR_OBSERVATION_UNAVAILABLE'};}
  finally{clearTimeout(timer);}
}
