import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

export const continuousRecordingKey=Symbol.for('workbench.continuous-recording');

// One encoder consumes the currently active page. Account switches change the
// source of frames, not the video shown to the reviewer.
export class ContinuousRecording {
  constructor(directory,size){this.directory=directory;this.size=size;this.frames=0;this.pages=new Set();}
  async start(page) {
    await fs.mkdir(this.directory,{recursive:true});
    const exported=createRequire(import.meta.url)('playwright-core/lib/coreBundle').registry;
    const encoder=(exported.registry||exported).findExecutable('ffmpeg').executablePath();
    this.output=path.join(this.directory,'test-recording.partial.webm');
    this.child=spawn(encoder,['-hide_banner','-loglevel','error','-n','-f','image2pipe','-c:v','mjpeg','-framerate','10','-i','pipe:0',
      '-an','-c:v','libvpx','-deadline','realtime','-cpu-used','6','-crf','8','-b:v','6000k','-pix_fmt','yuv420p',
      '-vf',`scale=${this.size.width}:${this.size.height}`,'-f','webm',this.output],{windowsHide:true,shell:false,stdio:['pipe','ignore','pipe']});
    this.done=new Promise(resolve=>{this.child.once('error',()=>resolve(-1));this.child.once('exit',code=>resolve(code));});
    this.child.stdin.on('error',()=>{this.error='CONTINUOUS_RECORDING_PIPE_FAILED';});
    this.child.stderr.resume();
    this.timer=setInterval(()=>{
      if(this.frame && !this.error && !this.child.stdin.writableNeedDrain){this.child.stdin.write(this.frame);this.frames++;}
      if(!this.error && !this.suspended)void this.capture();
    },100);
    await this.switchTo(page);
  }
  async capture(){
    if(this.capturing || !this.page || !this.client)return;
    const page=this.page,client=this.client;let timer;
    // Capture compositor pixels without Playwright's font/layout waits. Those
    // waits can time out during normal navigation and stop a whole recording.
    const frame=async()=>{
      const metrics=await client.send('Page.getLayoutMetrics');
      const view=metrics.cssVisualViewport || metrics.visualViewport;
      const result=await client.send('Page.captureScreenshot',{format:'jpeg',quality:95,captureBeyondViewport:false,
        clip:{x:view.pageX,y:view.pageY,width:view.clientWidth,height:view.clientHeight,scale:this.scale*view.scale}});
      return Buffer.from(result.data,'base64');
    };
    this.capturing=Promise.race([frame(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('CONTINUOUS_RECORDING_CAPTURE_TIMED_OUT')),5000);})])
      .then(frame=>{if(this.page===page)this.frame=frame;})
      .catch(error=>{this.error=error.message==='CONTINUOUS_RECORDING_CAPTURE_TIMED_OUT'?error.message:'CONTINUOUS_RECORDING_CAPTURE_FAILED';this.failureReason=String(error.message).split('\n')[0].replace(/https?:\/\/\S+/g,'[URL]').slice(0,250);void client.detach().catch(()=>{});})
      .finally(()=>clearTimeout(timer));
    await this.capturing;this.capturing=null;
  }
  async suspend(){this.suspended=true;await this.capturing;}
  resume(){this.suspended=false;}
  async switchTo(page) {
    if(this.page===page)return;
    const suspended=this.suspended;
    this.suspended=true;
    try {
      await this.capturing;
      const previous=this.client;this.client=null;
      if(previous)await previous.detach().catch(()=>{});
      if(this.page)this.page[continuousRecordingKey]=false;
      this.page=page;this.pages.add(page);page[continuousRecordingKey]=true;
      this.client=await page.context().newCDPSession(page);
      this.scale=await page.evaluate(()=>devicePixelRatio);
      await this.capture();
    } finally {this.suspended=suspended;}
  }
  async stop() {
    clearInterval(this.timer);
    await this.capturing;
    if(!this.error)await this.capture();
    await this.client?.detach().catch(()=>{});
    for(const page of this.pages)page[continuousRecordingKey]=false;
    if(this.frame && !this.error){this.child.stdin.write(this.frame);this.frames++;}
    this.child.stdin.end();
    let timer;
    const code=await Promise.race([this.done,new Promise(resolve=>{timer=setTimeout(()=>{this.child.kill();resolve(-1);},10000);})]);
    clearTimeout(timer);
    if(code!==0 || this.error || !this.frames)throw Error(this.error||'CONTINUOUS_RECORDING_INCOMPLETE');
    await fs.rename(this.output,path.join(this.directory,'test-recording.webm'));
    return {file_name:'test-recording.webm',frames:this.frames,size:this.size};
  }
}
