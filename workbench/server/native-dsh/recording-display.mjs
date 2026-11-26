import { execFileSync } from 'node:child_process';

export function recordingDisplay(value) {
  const {width,height,scale=1,source='EXPLICIT'}=value || {};
  if(![width,height,scale].every(Number.isFinite) || width<640 || height<480 || width>7680 || height>4320 || scale<1 || scale>4)
    throw Error('RECORDING_DISPLAY_INVALID');
  return {source,viewport:{width:Math.round(width/scale),height:Math.round(height/scale)},deviceScaleFactor:scale,
    size:{width:Math.round(width/2)*2,height:Math.round(height/2)*2}};
}

// The local workbench and test browser share this Windows desktop. Enumerating
// window titles locates the workbench monitor without reading browsing data.
export function detectRecordingDisplay() {
  if(process.platform!=='win32')return recordingDisplay({width:1280,height:800,source:'DEFAULT_SCREEN_UNAVAILABLE'});
  const script=`Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class RecordingDisplay {
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
 [StructLayout(LayoutKind.Sequential)] public struct MonitorInfo {public int size;public Rect monitor,work;public int flags;}
 public delegate bool Callback(IntPtr h,IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback,IntPtr p);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int max);
 [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);
 [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr h,ref MonitorInfo info);
 [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr h,int type,out uint x,out uint y);
 public static string Read() {
  IntPtr target=IntPtr.Zero;
  EnumWindows((h,p)=>{var title=new StringBuilder(512);GetWindowText(h,title,512);
   if(IsWindowVisible(h)&&title.ToString().Contains("测试工作台")){target=h;return false;}return true;},IntPtr.Zero);
  var previous=SetThreadDpiAwarenessContext(new IntPtr(-4));
  var monitor=MonitorFromWindow(target,1);uint x,y;GetDpiForMonitor(monitor,0,out x,out y);
  if(target!=IntPtr.Zero)x=GetDpiForWindow(target);
  var info=new MonitorInfo();info.size=Marshal.SizeOf(info);
  if(!GetMonitorInfo(monitor,ref info))throw new Exception("MONITOR_UNAVAILABLE");
  SetThreadDpiAwarenessContext(previous);
  return String.Format(System.Globalization.CultureInfo.InvariantCulture,"{0},{1},{2},{3}",info.monitor.right-info.monitor.left,info.monitor.bottom-info.monitor.top,Math.Max(96,x)/96.0,target==IntPtr.Zero?"PRIMARY_SCREEN":"WORKBENCH_SCREEN");
 }
}
'@
[RecordingDisplay]::Read()`;
  try {
    const text=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {encoding:'utf8',windowsHide:true,timeout:8000,stdio:['ignore','pipe','pipe']}).trim();
    const [width,height,scale,source]=text.split(',');
    return recordingDisplay({width:Number(width),height:Number(height),scale:Number(scale),source});
  }catch{return recordingDisplay({width:1280,height:800,source:'DEFAULT_SCREEN_UNAVAILABLE'});}
}
