using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Collections;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Standalone diagnostic host. It never writes to a selected document, invokes
// a model, starts a web service, or records extracted document text.
public sealed class ProbeEngine {
    const int MaxInput=10*1024*1024;
    readonly string root,reportDir;
    readonly Action<string> progress;
    readonly int pythonTimeout,officeTimeout,fileTimeout;
    readonly JavaScriptSerializer json=new JavaScriptSerializer {MaxJsonLength=40*1024*1024,RecursionLimit=64};
    readonly object logLock=new object();
    readonly List<Dictionary<string,object>> files=new List<Dictionary<string,object>>();
    readonly Stopwatch clock=Stopwatch.StartNew();
    readonly string runId=Guid.NewGuid().ToString("D");
    readonly UTF8Encoding utf8=new UTF8Encoding(false);
    string currentFile="batch";
    int cleanupIncomplete;
    Dictionary<string,object> report;
    static readonly HashSet<string> MetaKeys=new HashSet<string>(new[]{"status","code","phase","hresult","hresult_hex","provider","registry_view","process_bits","os_bits","clr_version","os_version","progid","registration_status","clsid","server_process","server_exists","server_version","installation_status","office_processes_before","office_processes_after","document_count","owned_process_count","read_only","segment_count","paragraph_count","table_count","character_count","cleanup_status","error_type","error_summary","phase_elapsed_ms","process_identified","new_process","busy_reason","checks","attempts","diagnostic","scope","installed_hint","display_name","display_version","hint_count","permission_denied_count","installation","wps_installed_hint","hints","count","word","wps","macros_disabled","link_updates_disabled"});

    public ProbeEngine(string baseRoot,string reportDirectory,Action<string> onProgress,int pythonTimeoutMs=30000,int officeTimeoutMs=90000,int fileTimeoutMs=240000) {
        root=Path.GetFullPath(baseRoot).TrimEnd(Path.DirectorySeparatorChar);
        reportDir=Path.GetFullPath(reportDirectory).TrimEnd(Path.DirectorySeparatorChar);
        if(reportDir.Equals(root,StringComparison.OrdinalIgnoreCase)||reportDir.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new ArgumentException("REPORT_MUST_BE_OUTSIDE_PROGRAM_DIRECTORY");
        if(pythonTimeoutMs<100||pythonTimeoutMs>30000||officeTimeoutMs<100||officeTimeoutMs>90000||fileTimeoutMs<100||fileTimeoutMs>240000)throw new ArgumentException("PROBE_BUDGET_INVALID");
        pythonTimeout=pythonTimeoutMs;officeTimeout=officeTimeoutMs;fileTimeout=fileTimeoutMs;
        progress=onProgress??delegate{};
    }
    static Dictionary<string,object> Map(params object[] values) {
        var result=new Dictionary<string,object>();for(int i=0;i<values.Length;i+=2)result[(string)values[i]]=values[i+1];return result;
    }
    static string Hash(byte[] data) {using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(data)).Replace("-","").ToLowerInvariant();}
    static string FileHash(string file) {using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite))using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();}
    static Dictionary<string,object> AsMap(object value) {return value as Dictionary<string,object>??new Dictionary<string,object>();}
    static object[] AsArray(object value) {return value as object[]??new object[0];}
    static string Text(Dictionary<string,object> value,string key) {object item;return value.TryGetValue(key,out item)?Convert.ToString(item):"";}
    static object Value(Dictionary<string,object> value,string key) {object item;return value.TryGetValue(key,out item)?item:null;}
    static string SafeCode(string value) {return value!=null&&Regex.IsMatch(value,@"^[A-Z][A-Z0-9_]{0,99}$")?value:"PROBE_OPERATION_FAILED";}
    static Dictionary<string,object> SafeError(Exception error) {
        var native=error as System.ComponentModel.Win32Exception;
        return Map("error_type",error.GetType().FullName,"hresult",error.HResult,"hresult_hex","0x"+unchecked((uint)error.HResult).ToString("X8"),"native_error_code",native==null?(object)null:native.NativeErrorCode);
    }
    static object Metadata(object value,int depth=0) {
        if(depth>6)return null;
        if(value==null||value is bool||value is int||value is long||value is decimal||value is double)return value;
        var text=value as string;
        if(text!=null)return Regex.IsMatch(text,@"^[A-Za-z0-9_.:+ (){}-]{0,180}$")?text:null;
        var dictionary=value as Dictionary<string,object>;
        if(dictionary!=null)return dictionary.Where(pair=>MetaKeys.Contains(pair.Key)).ToDictionary(pair=>pair.Key,pair=>Metadata(pair.Value,depth+1));
        var array=value as IEnumerable;
        if(array!=null){var rows=new List<object>();foreach(var item in array){if(rows.Count>=100)break;rows.Add(Metadata(item,depth+1));}return rows;}
        return null;
    }
    void Event(string stage,Dictionary<string,object> details=null,string level="info") {
        var row=Map("schema","document-read-probe/event-v1","at",DateTime.UtcNow.ToString("o"),"run_id",runId,"file_id",currentFile,"stage",stage,"elapsed_ms",clock.ElapsedMilliseconds,"level",level,"details",details??Map());
        lock(logLock){using(var writer=new StreamWriter(Path.Combine(reportDir,"events.jsonl"),true,utf8)){writer.WriteLine(json.Serialize(row));writer.Flush();}}
    }
    void Say(string value) {try{progress(value);}catch{} }
    void Stage(string stage,Dictionary<string,object> details=null) {Event(stage,details);Say(currentFile+"："+stage);}
    void Save() {
        report["finished_at"]=DateTime.UtcNow.ToString("o");report["elapsed_ms"]=clock.ElapsedMilliseconds;
        report["file_count"]=files.Count;
        report["passed_count"]=files.Count(file=>Text(file,"status")=="PASSED");
        report["failed_count"]=files.Count(file=>Text(file,"status")=="FAILED");
        report["failed_route_count"]=files.Sum(file=>Convert.ToInt32(Value(file,"failed_route_count")??0));
        report["cleanup_incomplete_count"]=cleanupIncomplete;
        report["wps_test_passed_count"]=files.Count(file=>Text(file,"wps_test_status")=="PASSED");
        report["wps_test_failed_count"]=files.Count(file=>Text(file,"wps_test_status")=="FAILED");
        report["wps_test_not_run_count"]=files.Count(file=>Text(file,"file_extension")==".docx"&&Text(file,"wps_test_status")=="NOT_RUN");
        string reportFile=Path.Combine(reportDir,"report.json"),temporary=reportFile+".tmp";
        File.WriteAllText(temporary,json.Serialize(report)+Environment.NewLine,utf8);
        if(File.Exists(reportFile))File.Replace(temporary,reportFile,null);else File.Move(temporary,reportFile);
    }
    static Dictionary<string,object> View(byte[] body) {
        string container=body.Length>=4&&body[0]==0x50&&body[1]==0x4b&&body[2]==3&&body[3]==4?"ZIP":body.Length>=8&&body[0]==0xd0&&body[1]==0xcf&&body[2]==0x11&&body[3]==0xe0?"OLE_COMPOUND":"NON_ZIP";
        return Map("bytes",body.Length,"sha256",Hash(body),"container",container,"signature_hex",BitConverter.ToString(body.Take(8).ToArray()).Replace("-","").ToLowerInvariant());
    }
    static byte[] InputBytes(string file) {
        using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite)) {
            if(stream.Length==0||stream.Length>MaxInput)throw new ProbeFailure("PROBE_SOURCE_SIZE_INVALID");
            using(var copy=new MemoryStream()){var buffer=new byte[65536];int read;while((read=stream.Read(buffer,0,buffer.Length))>0){if(copy.Length+read>MaxInput)throw new ProbeFailure("PROBE_SOURCE_SIZE_INVALID");copy.Write(buffer,0,read);}return copy.ToArray();}
        }
    }
    static string Quote(string value) {
        if(value==null||value.IndexOf('\0')>=0)throw new ArgumentException("PROCESS_ARGUMENT_INVALID");
        var result=new StringBuilder("\"");int slashes=0;
        foreach(char ch in value){if(ch=='\\'){slashes++;continue;}if(ch=='\"'){result.Append('\\',slashes*2+1);result.Append(ch);slashes=0;continue;}result.Append('\\',slashes);slashes=0;result.Append(ch);}result.Append('\\',slashes*2);return result.Append('"').ToString();
    }
    static string ReadBounded(StreamReader reader,int limit) {
        var text=new StringBuilder();var buffer=new char[8192];int size;
        while((size=reader.Read(buffer,0,buffer.Length))>0){if(text.Length+size>limit)throw new ProbeFailure("PROBE_WORKER_OUTPUT_LIMIT");text.Append(buffer,0,size);}return text.ToString();
    }
    sealed class ProcessResult {
        public string stdout="",stderr="",code="",status="FAILED";public int? exit;public long elapsed;public bool timedOut,cancelled;
        public Dictionary<string,object> Summary() {return Map("status",status,"code",code,"exit_code",exit,"elapsed_ms",elapsed,"timed_out",timedOut,"cancelled",cancelled,"stdout_characters",stdout.Length,"stderr_characters",stderr.Length);}
    }
    sealed class ProbeFailure:Exception {public ProbeFailure(string code):base(code){} }
    ProcessResult Run(string executable,string[] args,byte[] input,int budget,CancellationToken cancellation,string trace=null,string route="") {
        var result=new ProcessResult();var watch=Stopwatch.StartNew();int traceLines=0;string lastPhase="";
        var info=new ProcessStartInfo {FileName=executable,Arguments=String.Join(" ",args.Select(Quote)),UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8,WorkingDirectory=root};
        var keep=new HashSet<string>(new[]{"SYSTEMROOT","WINDIR","COMSPEC","PATH","TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","PROGRAMFILES","PROGRAMFILES(X86)","PROGRAMW6432","COMMONPROGRAMFILES","COMMONPROGRAMFILES(X86)","COMMONPROGRAMW6432","ALLUSERSPROFILE","USERNAME","USERDOMAIN","USERDNSDOMAIN","SYSTEMDRIVE","SESSIONNAME","LOGONSERVER","HOMEDRIVE","HOMEPATH"});
        foreach(string key in info.EnvironmentVariables.Keys.Cast<string>().ToArray())if(!keep.Contains(key.ToUpperInvariant()))info.EnvironmentVariables.Remove(key);
        using(var process=new Process {StartInfo=info}) {
            Task<string> output=null,errorOutput=null;Task inputTask=null;
            try {
                cancellation.ThrowIfCancellationRequested();process.Start();
                output=Task.Factory.StartNew(()=>ReadBounded(process.StandardOutput,32*1024*1024),CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
                errorOutput=Task.Factory.StartNew(()=>ReadBounded(process.StandardError,256*1024),CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
                inputTask=Task.Factory.StartNew(()=>{try{if(input!=null)process.StandardInput.BaseStream.Write(input,0,input.Length);}catch(IOException){}catch(ObjectDisposedException){}finally{try{process.StandardInput.Close();}catch{}}},CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
                long reported=-1;
                while(!process.WaitForExit(100)) {
                    if(trace!=null)PollTrace(trace,ref traceLines,ref lastPhase,route);
                    if(cancellation.IsCancellationRequested){result.cancelled=true;result.code="PROBE_CANCELLED";break;}
                    if(watch.ElapsedMilliseconds>=budget){result.timedOut=true;result.code="PROBE_WORKER_TIMEOUT";break;}
                    if(output.IsFaulted||errorOutput.IsFaulted){result.code="PROBE_WORKER_OUTPUT_LIMIT";break;}
                    long second=watch.ElapsedMilliseconds/1000;
                    if(second!=reported){reported=second;Say(currentFile+"："+route+" / "+(lastPhase.Length==0?"等待读取进程":lastPhase)+"，已等待 "+second+" 秒（上限 "+Math.Ceiling(budget/1000.0)+" 秒）");}
                }
                if(!process.HasExited){process.Kill();if(!process.WaitForExit(3000))result.code="PROBE_WORKER_STOP_UNCONFIRMED";}
                if(process.HasExited)result.exit=process.ExitCode;
                if(output.Wait(3000))result.stdout=output.Result;
                if(errorOutput.Wait(3000))result.stderr=errorOutput.Result;
                if(result.code.Length==0){result.status=result.exit==0?"SUCCEEDED":"FAILED";result.code=result.exit==0?"OK":"PROBE_WORKER_EXIT_NONZERO";}
                Event("WORKER_FINISHED",Map("route",route,"status",result.status,"code",result.code,"elapsed_ms",watch.ElapsedMilliseconds,"exit_code",result.exit,"timed_out",result.timedOut,"cancelled",result.cancelled,"last_phase",lastPhase,"stdout_characters",result.stdout.Length,"stderr_characters",result.stderr.Length),result.status=="SUCCEEDED"?"info":"error");
            }catch(Exception error) {
                if(error is OperationCanceledException){result.cancelled=true;result.code="PROBE_CANCELLED";}else if(error is AggregateException && ((AggregateException)error).Flatten().InnerExceptions.Any(e=>e is ProbeFailure))result.code="PROBE_WORKER_OUTPUT_LIMIT";else result.code="PROBE_WORKER_START_OR_IO_FAILED";
                try{if(!process.HasExited){process.Kill();process.WaitForExit(3000);}}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                Event("WORKER_FAILED",Map("route",route,"code",result.code,"error",SafeError(error),"last_phase",lastPhase,"elapsed_ms",watch.ElapsedMilliseconds),"error");
            }finally {
                if(trace!=null)PollTrace(trace,ref traceLines,ref lastPhase,route);
                result.elapsed=watch.ElapsedMilliseconds;
                if(result.code.Length==0)result.code="PROBE_WORKER_FAILED";
            }
        }
        return result;
    }
    void PollTrace(string file,ref int seen,ref string phase,string route) {
        if(!File.Exists(file))return;
        try {
            var info=new FileInfo(file);if(info.Length>1024*1024){Event("OFFICE_TRACE_LIMIT",Map("route",route),"warn");return;}
            string text;using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite))using(var reader=new StreamReader(stream,Encoding.UTF8))text=reader.ReadToEnd();
            var lines=text.Split('\n');
            for(;seen<lines.Length-1;seen++)try {
                var row=AsMap(json.DeserializeObject(lines[seen]));
                string stage=Text(row,"phase"),eventName=Text(row,"event");
                if(Text(row,"schema")!="workbench/office-diagnostic-v1"||!Regex.IsMatch(stage,@"^[A-Z0-9_]{1,80}$")||!Regex.IsMatch(eventName,@"^[A-Za-z0-9_.-]{1,80}$"))continue;
                phase=stage;
                Event("OFFICE_STAGE",Map("route",route,"phase",stage,"event",eventName,"provider",Metadata(Value(row,"provider")),"worker_elapsed_ms",Value(row,"elapsed_ms"),"details",Metadata(Value(row,"details"))),eventName.EndsWith(".failed")?"error":"info");
                Say(currentFile+"："+route+" / "+stage);
            }catch(ArgumentException){Event("OFFICE_TRACE_INVALID",Map("route",route),"warn");}
        }catch(IOException){}catch(UnauthorizedAccessException){}
    }
    int Budget(Stopwatch fileClock,int requested) {int remaining=fileTimeout-(int)fileClock.ElapsedMilliseconds;if(remaining<=0)throw new ProbeFailure("PROBE_FILE_TIMEOUT");return Math.Min(requested,remaining);}
    Dictionary<string,object> Counts(Dictionary<string,object> value,string extension) {
        if(extension==".docx") {
            var segments=AsArray(Value(value,"segments")).Select(AsMap).Where(row=>Text(row,"text").Trim().Length>0).ToArray();
            if(segments.Length>20000)throw new ProbeFailure("PROBE_RESULT_LIMIT");
            long characters=segments.Sum(row=>(long)Text(row,"text").Length);if(characters>2000000)throw new ProbeFailure("PROBE_RESULT_LIMIT");
            return Map("segment_count",segments.Length,"paragraph_count",segments.Count(row=>Text(row,"kind")=="paragraph"),"table_cell_count",segments.Count(row=>Text(row,"kind")=="table_cell"),"character_count",characters,"readable_empty",segments.Length==0,"images_read",false);
        }
        var sheets=AsArray(Value(value,"sheets")).Select(AsMap).ToArray();long cells=0,rows=0,formulas=0;
        foreach(var sheet in sheets)foreach(var row in AsArray(Value(sheet,"rows")).Select(AsMap)){rows++;foreach(var cell in AsArray(Value(row,"cells")).Select(AsMap)){cells++;if(Text(cell,"kind")=="formula")formulas++;}}
        if(sheets.Length>100||cells>200000)throw new ProbeFailure("PROBE_RESULT_LIMIT");
        var codes=AsArray(Value(value,"issues")).Select(AsMap).Select(issue=>Text(issue,"code")).Where(code=>Regex.IsMatch(code,@"^XLSX_[A-Z0-9_]+$")).Distinct().Take(100).ToArray();
        return Map("sheet_count",sheets.Length,"row_count",rows,"cell_count",cells,"formula_count",formulas,"issue_codes",codes,"readable_empty",cells==0,"images_read",false);
    }
    const string DirectPython="import sys,io,json,hashlib,runpy\nkind,worker,file=sys.argv[1:4]\nbody=open(file,'rb').read(10485761)\nview={'bytes':len(body),'sha256':hashlib.sha256(body).hexdigest(),'container':'ZIP' if body[:4]==b'PK\\x03\\x04' else ('OLE_COMPOUND' if body[:4]==b'\\xd0\\xcf\\x11\\xe0' else 'NON_ZIP'),'signature_hex':body[:8].hex()}\ntry:\n ns=runpy.run_path(worker)\n if kind=='.docx': result={'status':'OK','segments':ns['read_segments'](body)}\n else:\n  deps=ns['load_dependencies'](); result={'status':'OK',**ns['read_workbook'](body,*deps)}\nexcept ValueError as error:\n code=str(error); result={'status':'ERROR','code':code if __import__('re').fullmatch(r'(?:REQUIREMENT|XLSX)_[A-Z0-9_]+',code) else 'PROBE_PYTHON_READ_FAILED'}\nexcept Exception: result={'status':'ERROR','code':'PROBE_PYTHON_READ_FAILED'}\nresult['_probe_view']=view\nsys.stdout.buffer.write(json.dumps(result,ensure_ascii=False,separators=(',',':')).encode('utf-8'))";
    Dictionary<string,object> Python(string route,byte[] body,string original,string extension,Stopwatch fileClock,CancellationToken cancellation) {
        Stage(route+"_STARTED",Map("timeout_ms",Budget(fileClock,pythonTimeout)));
        string worker=Path.Combine(root,"workbench","server","requirements",extension==".docx"?"python-docx-reader.py":"python-xlsx-reader.py");
        string[] args=original==null?new[]{"-I","-B",worker}:new[]{"-I","-B","-c",DirectPython,extension,worker,original};
        var process=Run(Path.Combine(root,"runtime","python","python.exe"),args,body,Budget(fileClock,pythonTimeout),cancellation,null,route);
        var result=Map("route",route,"status","FAILED","code",process.code,"process",process.Summary());
        if(body!=null)result["source_view"]=View(body);
        if(process.status=="SUCCEEDED")try {
            var parsed=AsMap(json.DeserializeObject(process.stdout));
            if(original!=null) {
                var view=AsMap(Value(parsed,"_probe_view"));
                string digest=Text(view,"sha256"),container=Text(view,"container"),signature=Text(view,"signature_hex");
                if(!Regex.IsMatch(digest,@"^[a-f0-9]{64}$")||!new[]{"ZIP","OLE_COMPOUND","NON_ZIP"}.Contains(container)||!Regex.IsMatch(signature,@"^[a-f0-9]{2,16}$"))throw new ProbeFailure("PROBE_PYTHON_VIEW_INVALID");
                result["source_view"]=Map("bytes",Value(view,"bytes"),"sha256",digest,"container",container,"signature_hex",signature);
            }
            if(Text(parsed,"status")=="OK") {result["counts"]=Counts(parsed,extension);result["status"]="PASSED";result["code"]="OK";}
            else result["code"]=SafeCode(Text(parsed,"code"));
        }catch(Exception error) {result["code"]=error is ProbeFailure?error.Message:"PROBE_PYTHON_RESULT_INVALID";result["error"]=SafeError(error);}
        Event(route+"_FINISHED",result,Text(result,"status")=="PASSED"?"info":"warn");return result;
    }
    Dictionary<string,object> Office(string route,string snapshot,string temporary,string provider,Stopwatch fileClock,CancellationToken cancellation) {
        string directory=Path.Combine(temporary,provider);Directory.CreateDirectory(directory);
        string owner=Path.Combine(directory,"owner.json"),trace=Path.Combine(directory,"diagnostics.ndjson");
        var result=Map("route",route,"status","FAILED","code","PROBE_OFFICE_READ_FAILED");
        try {
            Stage(route+"_STARTED",Map("provider",provider,"timeout_ms",Budget(fileClock,officeTimeout)));
            var process=Run(Path.Combine(root,"workbench","server","requirements","office-word-reader.exe"),new[]{"read","--input",snapshot,"--owner",owner,"--provider",provider,"--diagnostics",trace},null,Budget(fileClock,officeTimeout),cancellation,trace,route);
            result["process"]=process.Summary();result["code"]=process.code;
            if(process.status=="SUCCEEDED")try {
                var parsed=AsMap(json.DeserializeObject(process.stdout.TrimStart('\ufeff')));
                result["office"]=Metadata(parsed);
                if(Text(parsed,"status")=="PARTIAL"){result["counts"]=Counts(parsed,".docx");result["status"]="PASSED";result["code"]="OK";result["resolved_provider"]=Text(parsed,"provider");}
                else result["code"]=SafeCode(Text(parsed,"code"));
            }catch(Exception error){result["code"]=error is ProbeFailure?error.Message:"PROBE_OFFICE_RESULT_INVALID";result["error"]=SafeError(error);}
        }finally {
            if(File.Exists(owner)) {
                Stage("OFFICE_CLEANUP_STARTED",Map("route",route,"timeout_ms",6000));
                var cleanup=Run(Path.Combine(root,"workbench","server","requirements","office-word-reader.exe"),new[]{"cleanup","--owner",owner,"--diagnostics",trace},null,6000,CancellationToken.None,trace,route+"_CLEANUP");
                result["cleanup"]=cleanup.Summary();
                if(cleanup.status!="SUCCEEDED"){cleanupIncomplete++;Event("OFFICE_CLEANUP_INCOMPLETE",Map("route",route,"code",cleanup.code),"error");}
            }else result["cleanup"]=Map("status","NOT_NEEDED");
        }
        Event(route+"_FINISHED",result,Text(result,"status")=="PASSED"?"info":"warn");return result;
    }
    void VerifyPackage(CancellationToken cancellation) {
        Stage("PACKAGE_VERIFICATION_STARTED");var watch=Stopwatch.StartNew();
        if((File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)throw new ProbeFailure("PROBE_MANIFEST_REPARSE_POINT");
        var manifest=AsMap(json.DeserializeObject(File.ReadAllText(Path.Combine(root,"probe-manifest.json"),Encoding.UTF8)));
        if(Text(manifest,"schema")!="document-read-probe/package-v1")throw new ProbeFailure("PROBE_MANIFEST_INVALID");
        var entries=AsArray(Value(manifest,"files"));if(entries.Length==0||entries.Length>200)throw new ProbeFailure("PROBE_MANIFEST_LIMIT");
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);long total=0;
        foreach(var entry in entries.Select(AsMap)) {
            cancellation.ThrowIfCancellationRequested();if(watch.ElapsedMilliseconds>30000)throw new ProbeFailure("PROBE_MANIFEST_TIMEOUT");
            string relative=Text(entry,"path"),expected=Text(entry,"sha256");
            if(String.IsNullOrEmpty(relative)||relative.IndexOf('\\')>=0||relative.IndexOf(':')>=0||relative.StartsWith("/")||relative.Split('/').Any(part=>String.IsNullOrEmpty(part)||part=="."||part==".."||part.EndsWith(".")||part.EndsWith(" "))||!Regex.IsMatch(expected,@"^[a-f0-9]{64}$")||!names.Add(relative))throw new ProbeFailure("PROBE_MANIFEST_PATH_INVALID");
            string file=root,actual;long bytes;
            try {
                foreach(string part in relative.Split('/')){file=Path.Combine(file,part);if((File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0){Event("PACKAGE_REPARSE_POINT_REJECTED",Map("path",relative),"error");throw new ProbeFailure("PROBE_MANIFEST_REPARSE_POINT");}}
                bytes=new FileInfo(file).Length;total+=bytes;if(total>200*1024*1024)throw new ProbeFailure("PROBE_MANIFEST_LIMIT");
                actual=FileHash(file);
            }catch(ProbeFailure){throw;}catch(Exception error){Event("PACKAGE_FILE_UNREADABLE",Map("path",relative,"error",SafeError(error)),"error");throw new ProbeFailure("PROBE_PACKAGE_FILE_UNREADABLE");}
            if(bytes!=Convert.ToInt64(Value(entry,"bytes"))||actual!=expected){Event("PACKAGE_FILE_CHANGED",Map("path",relative,"expected_sha256",expected,"actual_sha256",actual,"expected_bytes",Value(entry,"bytes"),"actual_bytes",bytes),"error");throw new ProbeFailure("PROBE_PACKAGE_FILE_CHANGED");}
        }
        foreach(string required in new[]{"runtime/python/python.exe","runtime/python/python314.dll","runtime/python/python314.zip","runtime/python/python314._pth","runtime/python/wheels/openpyxl-3.1.5-py2.py3-none-any.whl","runtime/python/wheels/et_xmlfile-2.0.0-py3-none-any.whl","runtime/python/wheels/defusedxml-0.7.1-py2.py3-none-any.whl","workbench/server/requirements/python-docx-reader.py","workbench/server/requirements/python-xlsx-reader.py","workbench/server/requirements/office-word-reader.exe","workbench/server/requirements/office-word-reader.build.json"})if(!names.Contains(required)){Event("PACKAGE_REQUIRED_FILE_MISSING",Map("path",required),"error");throw new ProbeFailure("PROBE_PACKAGE_REQUIRED_FILE_MISSING");}
        report["package"]=Map("version",Text(manifest,"version"),"file_count",entries.Length,"total_bytes",total,"status","VERIFIED","manifest_sha256",FileHash(Path.Combine(root,"probe-manifest.json")));
        Stage("PACKAGE_VERIFICATION_FINISHED",AsMap(report["package"]));
    }
    void ProbeOffice(CancellationToken cancellation) {
        string temporary=CreateTemporary();
        try {
            Stage("OFFICE_REGISTRATION_PROBE_STARTED");
            string trace=Path.Combine(temporary,"diagnostics.ndjson");
            var process=Run(Path.Combine(root,"workbench","server","requirements","office-word-reader.exe"),new[]{"probe","--provider","auto","--owner",Path.Combine(temporary,"owner.json"),"--diagnostics",trace},null,10000,cancellation,trace,"OFFICE_PROBE");
            var registration=Map("process",process.Summary());
            if(process.status=="SUCCEEDED")try{registration["office"]=Metadata(json.DeserializeObject(process.stdout.TrimStart('\ufeff')));}catch(ArgumentException){registration["code"]="PROBE_OFFICE_PROBE_INVALID";}
            report["office_registration"]=registration;
            Event("OFFICE_REGISTRATION_PROBE_FINISHED",registration);
        }finally{RemoveTemporary(temporary);}
    }
    string CreateTemporary() {string directory=Path.Combine(Path.GetTempPath(),"document-read-probe-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(directory);return directory;}
    void RemoveTemporary(string directory) {
        try {
            string parent=Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar),target=Path.GetFullPath(directory);
            if(!String.Equals(Path.GetDirectoryName(target),parent,StringComparison.OrdinalIgnoreCase)||!Path.GetFileName(target).StartsWith("document-read-probe-",StringComparison.Ordinal)||((File.GetAttributes(target)&FileAttributes.ReparsePoint)!=0))throw new ProbeFailure("PROBE_TEMP_OWNERSHIP_INVALID");
            Directory.Delete(target,true);Event("TEMPORARY_FILES_REMOVED");
        }catch(Exception error){cleanupIncomplete++;Event("TEMPORARY_CLEANUP_FAILED",Map("error",SafeError(error)),"error");}
    }
    void ReadFile(string selected,bool verifyWps,CancellationToken cancellation) {
        var watch=Stopwatch.StartNew();var routes=new List<Dictionary<string,object>>();
        string extension=Path.GetExtension(selected??"").ToLowerInvariant();
        var file=Map("file_id",currentFile,"file_extension",Regex.IsMatch(extension,@"^\.[a-z0-9]{1,8}$")?extension:"unknown","status","FAILED","routes",routes);
        files.Add(file);string temporary=null;byte[] body=null;
        try {
            cancellation.ThrowIfCancellationRequested();Stage("INPUT_READ_STARTED",Map("extension",file["file_extension"]));
            if(!new[]{".docx",".xlsx"}.Contains(extension))throw new ProbeFailure("PROBE_EXTENSION_UNSUPPORTED_DOCX_XLSX_ONLY");
            string original=Path.GetFullPath(selected);if(!Regex.IsMatch(original,@"^[A-Za-z]:[\\/]"))throw new ProbeFailure("PROBE_LOCAL_FILE_REQUIRED");
            body=InputBytes(original);file["input"]=View(body);Stage("INPUT_READ_FINISHED",AsMap(file["input"]));
            temporary=CreateTemporary();
            string bin=Path.Combine(temporary,"original.bin"),snapshot=Path.Combine(temporary,"source"+extension);
            using(var stream=new FileStream(bin,FileMode.CreateNew,FileAccess.Write,FileShare.None))stream.Write(body,0,body.Length);
            byte[] binView=InputBytes(bin);file["binary_snapshot"]=View(binView);
            if(Hash(binView)!=Hash(body))throw new ProbeFailure("PROBE_BINARY_SNAPSHOT_CHANGED");
            using(var stream=new FileStream(snapshot,FileMode.CreateNew,FileAccess.Write,FileShare.None))stream.Write(body,0,body.Length);
            byte[] readable=InputBytes(snapshot);file["extension_snapshot"]=View(readable);
            Stage("SNAPSHOTS_PREPARED",Map("original",file["input"],"binary_snapshot",file["binary_snapshot"],"extension_snapshot",file["extension_snapshot"],"same_view",Hash(body)==Hash(readable)));
            var raw=Python("PYTHON_ORIGINAL_BYTES",body,null,extension,watch,cancellation);routes.Add(raw);
            bool blocked=Text(raw,"code")=="PROBE_WORKER_TIMEOUT"||Text(raw,"code")=="PROBE_CANCELLED";
            if(!blocked&&Hash(body)!=Hash(readable))routes.Add(Python("PYTHON_EXTENSION_SNAPSHOT",readable,null,extension,watch,cancellation));
            if(!blocked)routes.Add(Python("PYTHON_ORIGINAL_PATH",null,original,extension,watch,cancellation));
            bool invalidZip=Text(raw,"code")=="REQUIREMENT_DOCX_INVALID_ZIP"&&body.Length>=512;
            if(extension==".docx"&&invalidZip)routes.Add(Office("OFFICE_AUTO",snapshot,temporary,"auto",watch,cancellation));
            if(extension==".docx"&&verifyWps&&(invalidZip||Text(raw,"status")=="PASSED"))routes.Add(Office("OFFICE_WPS",snapshot,temporary,"wps",watch,cancellation));
            else if(extension==".docx"&&verifyWps)Event("OFFICE_WPS_NOT_ATTEMPTED",Map("reason","STANDARD_PARSER_SAFETY_OR_RUNTIME_FAILURE","parser_code",Text(raw,"code")),"warn");
            cancellation.ThrowIfCancellationRequested();
            byte[] after=InputBytes(original);bool unchanged=Hash(after)==Hash(body)&&after.Length==body.Length;
            file["original_unchanged"]=unchanged;file["input_after"]=View(after);
            Event("SOURCE_INTEGRITY_CHECKED",Map("unchanged",unchanged,"before",file["input"],"after",file["input_after"]),unchanged?"info":"error");
            if(!unchanged)throw new ProbeFailure("PROBE_SOURCE_CHANGED_OR_VIEW_CHANGED");
            bool passed=routes.Any(route=>Text(route,"status")=="PASSED");file["status"]=passed?"PASSED":"FAILED";
            file["code"]=passed?"OK":"PROBE_ALL_READ_ROUTES_FAILED";
        }catch(Exception error) {
            file["status"]=error is OperationCanceledException?"CANCELLED":"FAILED";
            file["code"]=error is OperationCanceledException?"PROBE_CANCELLED":error is ProbeFailure?error.Message:"PROBE_FILE_READ_FAILED";
            file["error"]=SafeError(error);Event("FILE_FAILED",Map("code",file["code"],"error",file["error"]),"error");
            if(body!=null)try{file["original_unchanged"]=Hash(InputBytes(selected))==Hash(body);}catch(Exception integrityError){file["original_integrity_error"]=SafeError(integrityError);}
        }finally {
            file["elapsed_ms"]=watch.ElapsedMilliseconds;
            file["failed_route_count"]=routes.Count(route=>Text(route,"status")=="FAILED");
            var wps=routes.FirstOrDefault(route=>Text(route,"route")=="OFFICE_WPS");
            file["wps_test_status"]=wps==null?"NOT_RUN":Text(wps,"status");
            if(temporary!=null)RemoveTemporary(temporary);
            Event("FILE_FINISHED",Map("status",file["status"],"code",Value(file,"code"),"elapsed_ms",file["elapsed_ms"]));
            Say(currentFile+"："+(Text(file,"status")=="PASSED"?"读取成功（仅统计结果）":"读取未完成，详细原因已写入日志"));Save();
        }
    }
    public Dictionary<string,object> RunFiles(string[] paths,bool verifyWps,CancellationToken cancellation) {
        Directory.CreateDirectory(reportDir);
        if((File.GetAttributes(reportDir)&FileAttributes.ReparsePoint)!=0)throw new ArgumentException("REPORT_DIRECTORY_REPARSE_POINT_REJECTED");
        if(File.Exists(Path.Combine(reportDir,"report.json"))||File.Exists(Path.Combine(reportDir,"events.jsonl")))throw new ArgumentException("REPORT_DIRECTORY_MUST_BE_FRESH");
        report=Map("schema","document-read-probe/report-v1","version","0.1.0","run_id",runId,"started_at",DateTime.UtcNow.ToString("o"),"status","RUNNING","scope","Standalone local DOCX/XLSX reading diagnostic; does not establish Agent-host or complete-product acceptance.","document_text_included",false,"source_paths_included",false,"network_requests",0,"model_calls",0,"verify_wps",verifyWps,"budgets",Map("python_ms",pythonTimeout,"office_ms",officeTimeout,"file_ms",fileTimeout,"cleanup_extra_ms",6000,"maximum_files",10),"environment",Map("os_version",Environment.OSVersion.Version.ToString(),"os_bits",Environment.Is64BitOperatingSystem?64:32,"process_bits",IntPtr.Size*8,"clr_version",Environment.Version.ToString(),"processor_count",Environment.ProcessorCount,"temp_exists",Directory.Exists(Path.GetTempPath()),"system_root_present",!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SystemRoot"))),"files",files,"events_file","events.jsonl");
        try {
            Event("RUN_STARTED");Save();cancellation.ThrowIfCancellationRequested();
            if(paths==null||paths.Length==0||paths.Length>10)throw new ProbeFailure("PROBE_FILE_COUNT_INVALID");
            VerifyPackage(cancellation);Save();ProbeOffice(cancellation);Save();
            for(int i=0;i<paths.Length;i++){
                cancellation.ThrowIfCancellationRequested();currentFile="file-"+(i+1);ReadFile(paths[i],verifyWps,cancellation);
            }
            cancellation.ThrowIfCancellationRequested();
            report["status"]=files.All(file=>Text(file,"status")=="PASSED")?"COMPLETED":"COMPLETED_WITH_FAILURES";
        }catch(Exception error) {
            report["status"]=error is OperationCanceledException?"CANCELLED":"FAILED";
            report["code"]=error is OperationCanceledException?"PROBE_CANCELLED":error is ProbeFailure?error.Message:"PROBE_RUNTIME_FAILED";
            report["error"]=SafeError(error);Event("RUN_FAILED",Map("code",report["code"],"error",report["error"]),"error");
        }finally {currentFile="batch";Event("RUN_FINISHED",Map("status",report["status"]));Save();Say("验证结束："+report["status"]+"；诊断结果已保存。");}
        return report;
    }
}
