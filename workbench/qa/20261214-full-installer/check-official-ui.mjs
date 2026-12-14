// Read-only browser compatibility check on the one official server. The
// executable and browser come from the packaged distribution, not global npm.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const output=path.dirname(fileURLToPath(import.meta.url));
const program=path.resolve(process.argv[2]);
const receipt=JSON.parse(await fs.readFile(path.join(output,'official.json')));
const origin='http://127.0.0.1:4322';
const entry=origin+'/workspace/';
const get=async route=>{
  const r=await fetch(origin+route,{redirect:'error',signal:AbortSignal.timeout(10000)});
  assert.equal(r.status,200);
  return r;
};
const health=await (await get('/api/health')).json();
const release=JSON.parse(await fs.readFile(path.join(program,'workbench/release.json')));
assert.equal(health.status,'ready');
assert.equal(health.service,'approved-test-workbench');
assert.equal(health.service_identity.source_sha256,receipt.service_identity.source_sha256);
assert.equal(health.service_identity.release.version,release.version);
const assets=['app.js','case-content-view.js','case-review.js','test-case-template.xlsx'];
const hashes={};
await Promise.all(assets.map(async name=>{
  const [res,bytes]=await Promise.all([get('/workspace/'+name), fs.readFile(path.join(program,'workbench/web-v2',name))]);
  const hash=b=>createHash('sha256').update(b).digest('hex');
  hashes[name]=hash(Buffer.from(await res.arrayBuffer()));
  assert.equal(hashes[name],hash(bytes),name);
}));
const browsers=path.join(program,'runtime/browsers');
process.env.PLAYWRIGHT_BROWSERS_PATH=browsers;
const {chromium}=createRequire(path.join(program,'workbench/package.json'))('playwright');
assert(chromium.executablePath().startsWith(browsers));
const browser=await chromium.launch({headless:true});
try {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:940}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  await page.route('**/*',route=>{
    const req=route.request();
    return new URL(req.url()).origin===origin && req.method()==='GET' ? route.continue() : route.abort();
  });
  await page.goto(entry,{waitUntil:'domcontentloaded'});
  await page.locator('#workbench-version').filter({hasText:release.version}).waitFor();
  await page.locator('.sidebar').screenshot({path:path.join(output,'official-sidebar.png'),animations:'disabled'});
  assert.equal(errors.length,0);
  console.log(JSON.stringify({entry,release:release.version,status:health.status,browser:browser.version(),
    ui_version:await page.locator('#workbench-version').innerText(),page_errors:errors.length,matching_assets:hashes},null,2));
} finally {await browser.close();}
