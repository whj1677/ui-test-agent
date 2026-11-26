import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {createWorkbenchServer} from '../server/app.mjs';

async function request(manager,body,origin='http://127.0.0.1:4322') {
  const server=createWorkbenchServer({workbenchWindow:manager});
  const input=Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(input,{url:'/api/workbench/window',method:'POST',headers:{host:'127.0.0.1:4322',origin,'content-type':'application/json'}});
  return new Promise(resolve=>{
    const output=new EventEmitter();output.writeHead=status=>{output.status=status;};
    output.end=bytes=>{output.emit('finish');resolve({status:output.status,body:JSON.parse(String(bytes))});};
    server.emit('request',input,output);
  });
}

test('managed window endpoint opens a local route and rejects foreign origins and filesystem arguments',async()=>{
  const calls=[];
  const manager={open:async options=>{calls.push(options);return {opened:true};}};
  assert.equal((await request(manager,{route:'#/projects'})).status,200);
  assert.deepEqual(calls,[{route:'#/projects'}]);
  for(const body of [true,[],{originalPath:'C:/private.docx'},{route:4}]) assert.equal((await request(manager,body)).status,400);
  assert.equal((await request(manager,{},'https://foreign.invalid')).status,403);
  assert.equal(calls.length,1);
  assert.equal((await request(undefined,{})).status,503);
});
