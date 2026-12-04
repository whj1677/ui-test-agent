import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {chromium} from '@playwright/test';
import {writeAtomicJson} from './atomic-json.mjs';
import {diagnostics} from './diagnostics.mjs';

const ENTRY = 'http://127.0.0.1:4322/workspace/';
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_DRAFT_BYTES = 512 * 1024;
const draftKey = key => /^case-assistant-(?:draft|active):project-[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?$/.test(key);
const safeCode = error => /^(?:REQUIREMENT|WORKBENCH|WORKSPACE|XLSX)_[A-Z0-9_]{1,100}$/.test(error?.message || '') ? error.message : 'WORKBENCH_WINDOW_OPERATION_FAILED';

export function workbenchWindowEntry(route = '#/projects') {
  if (typeof route !== 'string' || route.length > 2048 || !/^#\/(?:projects(?:[/?].*)?|model-settings(?:\?.*)?)$/.test(route) || /[\u0000-\u0020\\#]/.test(route.slice(1)) || route.split('?')[0].split('/').some(part => part === '.' || part === '..')) throw Error('WORKBENCH_WINDOW_ROUTE_INVALID');
  return ENTRY + route;
}
function workspaceUrl(value) {
  try {const url = new URL(value);return url.origin === 'http://127.0.0.1:4322' && url.pathname === '/workspace/' && !url.username && !url.password;} catch {return false;}
}
function currentProject(value) {
  if (!workspaceUrl(value)) return null;
  return new URL(value).hash.match(/^#\/projects\/(project-[A-Za-z0-9_-]+)(?:[/?]|$)/)?.[1] || null;
}
function browserEnvironment(environment) {
  const allowed = ['SystemRoot','WINDIR','COMSPEC','PATH','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ALLUSERSPROFILE','USERNAME','USERDOMAIN','USERDNSDOMAIN','SYSTEMDRIVE','SESSIONNAME','LOGONSERVER','HOMEDRIVE','HOMEPATH','PLAYWRIGHT_BROWSERS_PATH','HOME','DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR','WAYLAND_DISPLAY'];
  const result = {};
  for (const name of allowed) {
    const entries = Object.entries(environment).filter(([key]) => key.toUpperCase() === name.toUpperCase());
    if (entries.length) result[name] = name === 'PATH' ? entries.map(([,value]) => value).filter(Boolean).join(path.delimiter) : entries.find(([key]) => key === name)?.[1] ?? entries[0][1];
  }
  return result;
}
function checkedDrafts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 100 || Buffer.byteLength(JSON.stringify(value)) > MAX_DRAFT_BYTES || Object.entries(value).some(([key,text]) => !draftKey(key) || typeof text !== 'string')) throw Error('WORKBENCH_WINDOW_DRAFT_INVALID');
  return value;
}
function installDocumentBridge({bindingName,mapKey,drafts,restoreKey}) {
  if (window !== window.top || location.origin !== 'http://127.0.0.1:4322' || location.pathname !== '/workspace/') return;
  const files = new Map();
  Object.defineProperty(window, mapKey, {value: files});
  if (sessionStorage.getItem(restoreKey) !== '1') {
    for (const [key,value] of Object.entries(drafts)) sessionStorage.setItem(key,value);
    sessionStorage.setItem(restoreKey,'1');
  }
  Object.defineProperty(window, 'workbenchLocalDocuments', {value: Object.freeze({
    available: true,
    async importFile(file, options = {}) {
      if (!(file instanceof File) || file.size < 1 || file.size > 10 * 1024 * 1024 || !/\.(docx|xlsx)$/i.test(file.name)) throw Error('WORKBENCH_WINDOW_FILE_INVALID');
      const token = crypto.randomUUID();
      files.set(token,file);
      try {return await window[bindingName]({token,options});} finally {files.delete(token);}
    },
  })});
}
async function reserveDownload(directory, suggested) {
  await fs.mkdir(directory, {recursive:true});
  let name = path.basename(String(suggested || '下载文件')).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/g,'').slice(0,180) || '下载文件';
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
  const extension = path.extname(name), stem = name.slice(0,name.length - extension.length);
  for (let index = 0; index < 10000; index++) {
    const fileName = index ? `${stem} (${index})${extension}` : name;
    const file = path.join(directory,fileName);
    try {const handle = await fs.open(file,'wx');const stat = await handle.stat();await handle.close();return {file,fileName,stat};} catch (error) {if (error.code !== 'EEXIST') throw error;}
  }
  throw Error('WORKBENCH_WINDOW_DOWNLOAD_NAME_EXHAUSTED');
}

export class ManagedWorkbenchWindow {
  #context = null;
  #page = null;
  #opening = null;
  #closing = null;
  #stopped = false;
  #imports = new Set();
  #downloads = new Set();
  #lastError = null;
  #dialogSession = null;
  #dialogOpen = false;
  #bindingName = '__workbenchImport_' + randomUUID().replaceAll('-','');
  #mapKey = '__workbenchFiles_' + randomUUID().replaceAll('-','');
  constructor({requirementsManager,profileDirectory,executablePath,browserType = chromium,environment = process.env,headless = false,downloadsDirectory = path.join(os.homedir(),'Downloads','测试Agent'),downloadTimeoutMs = 60000} = {}) {
    if (!profileDirectory || !path.isAbsolute(profileDirectory) || !downloadsDirectory || !path.isAbsolute(downloadsDirectory)) throw Error('WORKBENCH_WINDOW_PROFILE_INVALID');
    this.requirementsManager = requirementsManager;
    this.profileDirectory = profileDirectory;
    this.executablePath = executablePath;
    this.browserType = browserType;
    this.environment = environment;
    this.headless = headless;
    this.downloadsDirectory = downloadsDirectory;
    this.downloadTimeoutMs = downloadTimeoutMs;
    this.draftFile = path.join(profileDirectory,'pending-assistant-drafts.json');
  }
  get starting() {return Boolean(this.#opening);}
  get active() {return this.#imports.size > 0 || this.#downloads.size > 0 || this.#dialogOpen;}
  get documentReads() {return this.#imports.size;}
  diagnostics() {return {available: !this.#stopped,open: Boolean(this.#page && !this.#page.isClosed()),starting: this.starting,document_reads:this.#imports.size,pending_downloads:this.#downloads.size,dialog_pending:this.#dialogOpen,last_error:this.#lastError};}
  async open({route} = {}) {
    const entry = workbenchWindowEntry(route);
    if (this.#stopped) throw Error('WORKBENCH_WINDOW_STOPPING');
    if (this.#closing) await this.#closing;
    if (this.#opening) {await this.#opening;return this.open({route});}
    if (this.#page && !this.#page.isClosed()) {
      if (route !== undefined && this.#page.url() !== entry) {
        // Use the application's hash navigation; its dirty-state confirmation
        // remains visible to the user and is never accepted by this host.
        if (!workspaceUrl(this.#page.url())) throw Error('WORKBENCH_WINDOW_SOURCE_INVALID');
        await this.#page.evaluate(hash => {location.hash=hash;},new URL(entry).hash);
      }
      await this.#page.bringToFront();
      return {opened:true,reused:true,entry:ENTRY,route:new URL(this.#page.url()).hash};
    }
    this.#opening = this.#launch(entry);
    try {return await this.#opening;} finally {this.#opening = null;}
  }
  async #launch(entry) {
    let owned;
    try {
      let drafts = {};
      try {const stat = await fs.lstat(this.draftFile);if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_DRAFT_BYTES) throw Error('WORKBENCH_WINDOW_DRAFT_INVALID');drafts = checkedDrafts(JSON.parse(await fs.readFile(this.draftFile,'utf8')));} catch (error) {if (error.code !== 'ENOENT') throw error;}
      owned = await this.browserType.launchPersistentContext(this.profileDirectory,{headless:this.headless,chromiumSandbox:true,viewport:null,acceptDownloads:true,env:browserEnvironment(this.environment),...(this.executablePath ? {executablePath:this.executablePath} : {})});
      this.#context = owned;
      this.#page = owned.pages()[0] || await owned.newPage();
      const primary = this.#page;
      owned.on('close', () => {if (this.#context === owned) {this.#context = null;this.#page = null;this.#dialogSession = null;this.#dialogOpen = false;}});
      // Playwright otherwise auto-dismisses JS confirmations. These belong to
      // the human operating this window, including existing dirty-form guards.
      primary.on('dialog', () => {this.#dialogOpen=true;});
      this.#dialogSession = await owned.newCDPSession(primary);
      this.#dialogSession.on('Page.javascriptDialogClosed',() => {this.#dialogOpen=false;});
      await this.#dialogSession.send('Page.enable');
      await primary.exposeBinding(this.#bindingName,(source,payload) => this.#importFile(source,payload));
      await owned.addInitScript(installDocumentBridge,{bindingName:this.#bindingName,mapKey:this.#mapKey,drafts,restoreKey:'__workbenchDraftRestore:'+randomUUID()});
      primary.on('download',download => {
        const operation = this.#saveDownload(download,primary);
        this.#downloads.add(operation);
        void operation.finally(() => this.#downloads.delete(operation));
      });
      await primary.goto(entry,{waitUntil:'domcontentloaded',timeout:30000});
      const restored = await primary.evaluate(expected => Object.entries(expected).every(([key,value]) => sessionStorage.getItem(key) === value) && Boolean(window.workbenchLocalDocuments?.importFile),drafts);
      if (!restored) throw Error('WORKBENCH_WINDOW_BRIDGE_UNAVAILABLE');
      if (Object.keys(drafts).length) await fs.rm(this.draftFile);
      this.#lastError = null;
      await diagnostics.record('workbench-window','opened',{restored_drafts:Object.keys(drafts).length});
      return {opened:true,reused:false,entry:ENTRY,route:new URL(primary.url()).hash};
    } catch (error) {
      this.#lastError = safeCode(error);
      await owned?.close().catch(() => {});
      await diagnostics.record('workbench-window','open.failed',{code:this.#lastError},'error');
      throw Error(this.#lastError);
    }
  }
  async #importFile(source,payload) {
    if (this.#stopped || this.#closing) throw Error('WORKBENCH_WINDOW_STOPPING');
    const page = this.#page, context = this.#context;
    if (!page || source.page !== page || source.context !== context || source.frame !== page.mainFrame() || !workspaceUrl(page.url()) || source.frame.url() !== page.url()) throw Error('WORKBENCH_WINDOW_SOURCE_INVALID');
    const {token,options} = payload || {};
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(key => !['token','options'].includes(key)) || typeof token !== 'string' || !/^[a-f0-9-]{36}$/.test(token) || !options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['projectId','kind','epoch','request_id'].includes(key)) || typeof options.projectId !== 'string' || options.projectId !== currentProject(page.url()) || !['PRD','MRD','PROTOCOL'].includes(options.kind === undefined ? 'PRD' : options.kind)) throw Error('WORKBENCH_WINDOW_SOURCE_INVALID');
    const operation = this.#readFile(page,context,token,options);
    this.#imports.add(operation);
    try {return await operation;} finally {this.#imports.delete(operation);}
  }
  async #readFile(page,context,token,options) {
    let session;
    const group = 'workbench-file-' + token;
    try {
      session = await context.newCDPSession(page);
      const object = await session.send('Runtime.evaluate',{expression:`globalThis[${JSON.stringify(this.#mapKey)}]?.get(${JSON.stringify(token)})`,objectGroup:group});
      if (!object.result?.objectId || object.result.className !== 'File') throw Error('WORKBENCH_WINDOW_FILE_INVALID');
      const details = await session.send('Runtime.callFunctionOn',{objectId:object.result.objectId,functionDeclaration:'function(){return {name:this.name,size:this.size};}',returnByValue:true});
      const info = details.result?.value;
      if (!info || typeof info.name !== 'string' || !/\.(docx|xlsx)$/i.test(info.name) || !Number.isSafeInteger(info.size) || info.size < 1 || info.size > MAX_FILE_BYTES) throw Error('WORKBENCH_WINDOW_FILE_INVALID');
      const {path:originalPath} = await session.send('DOM.getFileInfo',{objectId:object.result.objectId});
      if (!originalPath || !path.isAbsolute(originalPath) || path.basename(originalPath) !== info.name) throw Error('WORKBENCH_WINDOW_FILE_NOT_LOCAL');
      if (this.#stopped || this.#closing || page.isClosed() || currentProject(page.url()) !== options.projectId) throw Error('WORKBENCH_WINDOW_SOURCE_INVALID');
      if (options.epoch !== undefined || options.request_id !== undefined) {
        return await this.requirementsManager.startLocalRead(options.projectId, {
          epoch: options.epoch, request_id: options.request_id, filePath: originalPath, kind: options.kind || 'PRD' });
      }
      const result = await this.requirementsManager.uploadLocal(options.projectId,{originalPath,kind:options.kind || 'PRD'});
      await diagnostics.record('workbench-window','document.imported',{kind:options.kind || 'PRD',bytes:info.size});
      return result;
    } catch (error) {
      const code = safeCode(error);this.#lastError = code;
      await diagnostics.record('workbench-window','document.failed',{code},'error');
      if (code === 'REQUIREMENT_LOCAL_READER_BUSY') throw error;
      throw Error(code);
    } finally {
      if (session) {
        await session.send('Runtime.evaluate',{expression:`globalThis[${JSON.stringify(this.#mapKey)}]?.delete(${JSON.stringify(token)})`}).catch(() => {});
        await session.send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(() => {});
        await session.detach().catch(() => {});
      }
    }
  }
  async #saveDownload(download,page) {
    let reserved,timer;
    const notify = async (action, arg) => {
      if (this.#dialogOpen) return;
      let timeout;
      try {
        await Promise.race([page.evaluate(action,arg), new Promise((_,reject) => {
          timeout=setTimeout(() => reject(Error('WORKBENCH_WINDOW_NOTICE_TIMEOUT')),500);
        })]);
      } catch (error) {
        await diagnostics.record('workbench-window','download.notice.failed',{code:safeCode(error)},'warn');
      } finally { clearTimeout(timeout); }
    };
    try {
      if (this.#closing || this.#stopped || page !== this.#page || !workspaceUrl(page.url())) {await download.cancel();throw Error('WORKBENCH_WINDOW_DOWNLOAD_CANCELLED');}
      reserved = await reserveDownload(this.downloadsDirectory,download.suggestedFilename());
      await Promise.race([download.saveAs(reserved.file),new Promise((_,reject) => {timer=setTimeout(() => {void download.cancel().catch(() => {});reject(Error('WORKBENCH_WINDOW_DOWNLOAD_TIMEOUT'));},this.downloadTimeoutMs);})]);
      clearTimeout(timer);
      await notify(({fileName}) => dispatchEvent(new CustomEvent('workbench-download-saved',{detail:{fileName,directoryLabel:'下载/测试Agent'}})),{fileName:reserved.fileName});
      await diagnostics.record('workbench-window','download.saved',{});
    } catch (error) {
      const code = safeCode(error);this.#lastError = code;
      if (reserved) {const stat = await fs.stat(reserved.file).catch(() => null);if (stat?.size === 0 && stat.ino === reserved.stat.ino && stat.birthtimeMs === reserved.stat.birthtimeMs) await fs.rm(reserved.file).catch(() => {});}
      await notify(() => dispatchEvent(new CustomEvent('workbench-download-failed')));
      await diagnostics.record('workbench-window','download.failed',{code},'error');
    } finally {clearTimeout(timer);}
  }
  async #saveDrafts() {
    if (!this.#page || this.#page.isClosed() || !workspaceUrl(this.#page.url())) return;
    if (this.#dialogOpen) throw Error('WORKBENCH_WINDOW_DIALOG_PENDING');
    let timer,entries;
    try {
      entries = await Promise.race([
        this.#page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage).filter(([key]) => key.startsWith('case-assistant-draft:') || key.startsWith('case-assistant-active:')))),
        new Promise((_,reject) => {timer=setTimeout(() => reject(Error('WORKBENCH_WINDOW_DRAFT_SAVE_TIMEOUT')),2000);}),
      ]);
    } finally {clearTimeout(timer);}
    checkedDrafts(entries);
    if (Object.keys(entries).length) await writeAtomicJson(this.draftFile,entries);
    else await fs.rm(this.draftFile,{force:true});
  }
  async close() {
    if (this.#closing) return this.#closing;
    this.#closing = (async () => {
      if (this.#opening) await this.#opening.catch(() => {});
      await Promise.allSettled([...this.#downloads]);
      if (!this.#context) return;
      await this.#saveDrafts();
      await this.#context.close();
    })();
    try {return await this.#closing;} finally {this.#closing = null;}
  }
  async shutdown() {this.#stopped = true;return this.close();}
}
