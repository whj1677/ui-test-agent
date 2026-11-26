// Imported by the runner-owned config in the Playwright worker.
import { setAccountEvidencePage } from './evidence-runtime.mjs';
export async function getAccountState(name = '') {
  const response = await fetch('http://127.0.0.1:' + process.env.WORKBENCH_ACCOUNT_PORT + '/', {
    method: 'POST', headers: {authorization:'Bearer ' + process.env.WORKBENCH_ACCOUNT_ACCESS, 'x-workbench-account':encodeURIComponent(name)},
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('NATIVE_DSH_ACCOUNT_LOGIN_REQUIRED');
  return response.json();
}

export function installAccountSwitch(names, baseURL, videoDirectory) {
  if (!names.length) return;
  let primary, pages;
  globalThis.workbenchAccountPage = async (source, name) => {
    if (!names.includes(name)) throw Error('NATIVE_DSH_ACCOUNT_NOT_BOUND');
    if (!primary || primary.isClosed()) { primary = source; pages = new Map([[names[0], primary]]); }
    const state = await getAccountState(name);
    if (!pages.has(name)) {
      const viewport=primary.viewportSize() || await primary.evaluate(()=>({width:innerWidth,height:innerHeight}));
      const deviceScaleFactor=await primary.evaluate(()=>devicePixelRatio);
      const size={width:Math.round(viewport.width*deviceScaleFactor),height:Math.round(viewport.height*deviceScaleFactor)};
      const context = await primary.context().browser().newContext({baseURL, storageState:state, serviceWorkers:'block', viewport, deviceScaleFactor, recordVideo:{dir:videoDirectory,size}});
      await context.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort());
      await context.routeWebSocket('**/*', socket => socket.close());
      pages.set(name, await context.newPage());
    }
    const target = pages.get(name);
    await target.bringToFront();
    await setAccountEvidencePage(target, name);
    return target;
  };
}
