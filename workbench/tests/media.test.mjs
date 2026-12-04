import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {Writable} from 'node:stream';
import { after, before, test } from 'node:test';
import { createWorkbenchServer, sendRegisteredMedia } from '../server/app.mjs';
import { sha256File } from '../server/integrity.mjs';
import { WorkbenchStore } from '../server/store.mjs';

let root;
let store;
let route;
function exchange(url, headers = {}, onChunk) {
  const request=Object.assign(new EventEmitter(),{method:'GET',url,headers});
  const chunks=[];
  const response=new Writable({write(chunk,encoding,done) {
    chunks.push(chunk);
    onChunk?.(response);
    done();
  }});
  response.writeHead=(status,headers)=>Object.assign(response,{status,headers});
  return {request,response,body:()=>Buffer.concat(chunks)};
}
async function get(id) {
  const {request,response,body}=exchange('/api/runs/'+runId+'/media/'+id);
  await route(request,response);
  return {status:response.status,headers:response.headers,body:body()};
}
const runId = 'run-media-12345678';

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-media-'));
  store = new WorkbenchStore(root);
  await store.init();
  await store.createRun({ run_id: runId, created_at: '2026-09-20T00:00:00.000Z', media: [] });
  const artifact = path.join(store.runDirectory(runId), 'artifacts', 'shot.png');
  await fs.mkdir(path.dirname(artifact), { recursive: true });
  await fs.writeFile(artifact, 'safe-image-bytes');
  const artifactSha = await sha256File(artifact);
  await store.updateRun(runId, (run) => ({ ...run, media: [{
    media_id: 'media-001', kind: 'screenshot', content_type: 'image/png', file_name: 'shot.png',
    relative_path: 'artifacts/shot.png', sha256: artifactSha, bytes: 16,
  }] }));
  route = createWorkbenchServer({store}).listeners('request')[0];
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

test('only indexed media for the selected run can be read', async () => {
  const response = await get('media-001');
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'safe-image-bytes');
  assert.equal(response.headers['content-type'], 'image/png');
  const unknown = await get('media-999');
  assert.equal(unknown.status, 404);
  const traversal = await get(encodeURIComponent('../run.json'));
  assert.notEqual(traversal.status, 200);
});

test('changed media bytes are not served as the registered attachment', async () => {
  const artifact = path.join(store.runDirectory(runId), 'artifacts', 'shot.png');
  await fs.writeFile(artifact, 'different-bytes!');
  const response = await get('media-001');
  assert.equal(response.status, 409);
});

test('concurrent large ranges share verification and abort releases the opened handle',async t=>{
  const bytes=Buffer.alloc(512*1024,65);
  const file=path.join(root,'video.webm');
  await fs.writeFile(file,bytes);
  await fs.utimes(file,new Date(0),new Date(Date.now()-1000));
  const media={relative_path:'video.webm',file_name:'video.webm',bytes:bytes.length,content_type:'video/webm',sha256:await sha256File(file)};
  const open=fs.open,handles=[];
  let hashed=0;
  t.mock.method(fs,'open',async (...args)=>{
    const handle=await open(...args);
    handles.push(handle);
    let serving=false;
    const stream=handle.createReadStream.bind(handle);
    handle.createReadStream=options=>{serving=true;return stream(options);};
    const read=handle.read.bind(handle);
    handle.read=async (...args)=>{
      const result=await read(...args);
      if (!serving) hashed+=result.bytesRead;
      return result;
    };
    return handle;
  });
  async function range(header,onChunk) {
    const {request,response,body}=exchange('/',{range:header},onChunk);
    await sendRegisteredMedia(request,response,root,media);
    return {status:response.status,headers:response.headers,body:body()};
  }
  const requests=await Promise.all([range('bytes=50-70'),range('bytes=150-170')]);
  for(const response of requests) {
    assert.equal(response.status,206);
    assert.deepEqual(response.body,bytes.subarray(50,71));
  }
  assert.equal(requests[1].headers['content-range'],'bytes 150-170/524288');
  assert.equal((await range('bytes=-5')).headers['content-range'],'bytes 524283-524287/524288');
  await range('bytes=0-',response=>response.destroy());
  assert.equal((await range('bytes=600000-')).status,416);
  assert.equal(hashed,bytes.length);
  assert.equal(handles.length,5);
  assert.ok(handles.every(handle=>handle.fd===-1));
});
