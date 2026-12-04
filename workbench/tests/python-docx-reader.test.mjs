import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {docxFixture,zip,PNG} from './fixtures/docx-image-fixture.mjs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {inspectDocument,extractDocxImages,sha256} from '../server/requirements/documents.mjs';
import {prepareImageParts} from '../server/requirements/images.mjs';
import {inspectDocumentWithOffice} from '../server/requirements/office-reader.mjs';
import {inspectPythonDocument,readPythonDocxSegments,resolveDocxPython} from '../server/requirements/python-docx-reader.mjs';

const input=()=>({kind:'PRD',fileName:'合成需求.docx',body:docxFixture({images:[]})});

test('real Python parser returns body segments with matching provenance',async()=>{
  const source=input();
  const actual=await inspectPythonDocument(source);
  const expected=inspectDocument(source);
  assert.deepEqual(actual.segments,expected.segments);
  assert.equal(actual.sha256,sha256(source.body));
  assert.ok(actual.segments.length>0);
});

test('unsafe ZIP paths and XML entities are rejected without invoking Office',async()=>{
  const body='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>text</w:t></w:r></w:p></w:body></w:document>';
  const unsafe=zip([['[Content_Types].xml','<Types/>'],['word/document.xml',body],['../escape','x']]);
  const entity=zip([['[Content_Types].xml','<Types/>'],['word/document.xml','<!DOCTYPE x [<!ENTITY a "bad">]>'+body]]);
  for(const bytes of [unsafe,entity]){
    await assert.rejects(inspectDocumentWithOffice({...input(),body:bytes},{reader:async()=>assert.fail('unsafe input must not reach Office')}),/REQUIREMENT_DOCX_(UNSAFE_ENTRY|XML_UNSAFE)/);
  }
});

test('paragraphs, table cells, empty paragraphs, tabs and line breaks retain their citations',async()=>{
  const xml=`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t> 第一段 </w:t><w:tab/><w:t>值</w:t><w:br/><w:t>第二行</w:t></w:r></w:p><w:p/>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格一</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>单元格二</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    <w:p><w:r><w:t>末尾</w:t></w:r></w:p></w:body></w:document>`;
  const source={kind:'PRD',fileName:'表格.docx',body:zip([['[Content_Types].xml','<Types/>'],['word/document.xml',xml]])};
  const actual=await inspectPythonDocument(source),expected=inspectDocument(source);
  assert.deepEqual(actual.segments,expected.segments);
  assert.deepEqual(actual.segments.map(s=>s.text),['第一段 \t值\n第二行','单元格一\n第二段','单元格二','末尾']);
  assert.equal(actual.reading_method,'python-docx');
});

test('image information and source hash remain unchanged for a DOCX read by Python',async()=>{
  const source={...input(),body:docxFixture()};
  const actual=await inspectPythonDocument(source),expected=inspectDocument(source);
  assert.deepEqual(actual.embedded_images,expected.embedded_images);
  assert.equal(actual.sha256,expected.sha256);
});

test('Python can read text which the former Node body parser missed',async()=>{
  const xml='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t><![CDATA[来自 Python 的文本]]></w:t></w:r></w:p></w:body></w:document>';
  const source={kind:'PRD',fileName:'差异.docx',body:zip([['[Content_Types].xml','<Types/>'],['word/document.xml',xml]])};
  assert.throws(()=>inspectDocument(source),/SOURCE_NO_READABLE_TEXT/);
  const result=await inspectPythonDocument(source);
  assert.equal(result.segments[0].text,'来自 Python 的文本');
  assert.equal(result.segments[0].quote_sha256,sha256('来自 Python 的文本'));
});

test('Python-only body and embedded image remain usable in later extraction',async()=>{
  const xml='<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t><![CDATA[正文]]></w:t><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p></w:body></w:document>';
  const relationships='<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image.png"/></Relationships>';
  const body=zip([['[Content_Types].xml','<Types/>'],['word/document.xml',xml],['word/_rels/document.xml.rels',relationships],['word/media/image.png',PNG]]);
  const source={snapshot_id:'synthetic',...await inspectPythonDocument({kind:'PRD',fileName:'图片.docx',body})};
  assert.deepEqual(extractDocxImages(body)[0].body,PNG);
  assert.deepEqual(prepareImageParts([source],new Map([['synthetic',body]]))[0].body,PNG);
  const altered=structuredClone(source);altered.embedded_images[0].sha256='0'.repeat(64);
  assert.throws(()=>prepareImageParts([altered],new Map([['synthetic',body]])),/SOURCE_INTEGRITY_FAILED/);
});

test('malformed Python body or metadata is rejected',async()=>{
  const result=[{kind:'paragraph',location:{paragraph:1},text:null}];
  await assert.rejects(inspectPythonDocument(input(),{reader:async()=>result}),/PYTHON_READ_FAILED/);
});

test('missing or non-absolute Python never silently searches PATH',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'python-reader-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await assert.rejects(resolveDocxPython({root,environment:{UI_TEST_AGENT_PYTHON:'python'}}),/PYTHON_RUNTIME_MISSING/);
  await fs.writeFile(path.join(root,'portable-manifest.json'),'{}');
  await assert.rejects(resolveDocxPython({root,environment:{UI_TEST_AGENT_PYTHON:process.execPath}}),/PYTHON_RUNTIME_MISSING/);
});

test('invalid DOCX may use Office fallback but Python failures do not fabricate a source',async()=>{
  const source={...input(),body:Buffer.alloc(1024,0x17)};
  let called=0;
  const result=await inspectDocumentWithOffice(source,{reader:async()=>{called++;return {status:'PARTIAL',provider:'wps',segments:[{kind:'paragraph',location:{paragraph:1},text:'合成'}]};}});
  assert.equal(called,1);assert.equal(result.reading_method,'local-office');
  await assert.rejects(inspectDocumentWithOffice(input(),{pythonReader:async()=>{throw Error('REQUIREMENT_PYTHON_READ_TIMEOUT');},reader:async()=>assert.fail('must not open Office for a timeout')}),/PYTHON_READ_TIMEOUT/);
});

test('an already-aborted read fails before starting a Python process',async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(readPythonDocxSegments(input().body,{signal:controller.signal,spawnImpl:()=>assert.fail('must not spawn')}),/PYTHON_READ_CANCELLED/);
});

test('a stalled Python process is stopped and reported as a timeout',async()=>{
  let killed=false;
  const spawnImpl=()=>{
    const child=new EventEmitter();child.stdout=new PassThrough();child.stdin=new PassThrough();
    child.kill=()=>{killed=true;queueMicrotask(()=>child.emit('close',null));};return child;
  };
  await assert.rejects(readPythonDocxSegments(input().body,{pythonPath:'synthetic',spawnImpl,timeoutMs:25}),/PYTHON_READ_TIMEOUT/);
  assert.equal(killed,true);
});
