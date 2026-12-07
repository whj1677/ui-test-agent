using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using System.Text.RegularExpressions;
using System.ComponentModel;

internal static class OfficeWordReader {
    static JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 24 * 1024 * 1024, RecursionLimit = 32 };
    static readonly Stopwatch Clock=Stopwatch.StartNew();
    static string DiagnosticFile,currentPhase="INITIALIZE",currentProvider="auto";
    static long phaseStarted;
    static int diagnosticSequence;
    internal static void ConfigureDiagnostics(string file,string owner) {
        if(file==null)return;
        if(owner==null || !Path.IsPathRooted(file) || !String.Equals(Path.GetDirectoryName(Path.GetFullPath(file)),Path.GetDirectoryName(Path.GetFullPath(owner)),StringComparison.OrdinalIgnoreCase)
            || !String.Equals(Path.GetFileName(file),"diagnostics.ndjson",StringComparison.Ordinal))throw new ArgumentException("OFFICE_DIAGNOSTIC_PATH_INVALID");
        DiagnosticFile=Path.GetFullPath(file);
    }
    static void Trace(string eventName,string phase,string provider,Dictionary<string,object> details) {
        if(DiagnosticFile==null)return;
        try {
            // This file contains only controlled metadata. Never serialize exception
            // messages, command lines, document content or complete filesystem paths.
            if(diagnosticSequence>=1000)return;
            var row=new Dictionary<string,object>{{"schema","workbench/office-diagnostic-v1"},{"sequence",++diagnosticSequence},{"event",eventName},{"phase",phase},{"provider",provider},{"elapsed_ms",Clock.ElapsedMilliseconds},{"details",details??new Dictionary<string,object>()}};
            string line=Json.Serialize(row);
            long currentBytes=File.Exists(DiagnosticFile)?new FileInfo(DiagnosticFile).Length:0;
            if(currentBytes+Encoding.UTF8.GetByteCount(line)+2>1024*1024)return;
            using(var stream=new FileStream(DiagnosticFile,FileMode.Append,FileAccess.Write,FileShare.Read))
            using(var writer=new StreamWriter(stream,new UTF8Encoding(false)))writer.WriteLine(line);
        } catch(IOException) { } catch(UnauthorizedAccessException) { } catch(System.Security.SecurityException) { }
    }
    static string Begin(string phase,string provider) {
        currentPhase=phase;currentProvider=provider;phaseStarted=Clock.ElapsedMilliseconds;
        Trace("stage.started",phase,provider,null);return phase;
    }
    static void Complete(Dictionary<string,object> details=null) {
        if(details==null)details=new Dictionary<string,object>();
        details["phase_elapsed_ms"]=Clock.ElapsedMilliseconds-phaseStarted;
        Trace("stage.completed",currentPhase,currentProvider,details);
    }
    internal static Dictionary<string,object> SafeError(Exception error) {
        string summary="OFFICE_OPERATION_FAILED";
        switch(unchecked((uint)error.HResult)) {
            case 0x80040154:summary="COM_CLASS_NOT_REGISTERED";break;
            case 0x80080005:summary="COM_SERVER_EXECUTION_FAILED";break;
            case 0x80070005:summary="ACCESS_DENIED";break;
            case 0x800706BA:summary="RPC_SERVER_UNAVAILABLE";break;
            case 0x80010001:summary="RPC_CALL_REJECTED";break;
            case 0x8001010A:summary="APPLICATION_BUSY";break;
            case 0x80070002:summary="FILE_NOT_FOUND";break;
        }
        if(error is UnauthorizedAccessException || error is System.Security.SecurityException)summary="ACCESS_DENIED";
        return new Dictionary<string,object>{{"error_type",error.GetType().FullName},{"hresult",error.HResult},{"hresult_hex","0x"+unchecked((uint)error.HResult).ToString("X8")},{"error_summary",summary}};
    }
    static void TraceError(Exception error,string phase,string provider) {
        var details=SafeError(error);details["phase_elapsed_ms"]=Clock.ElapsedMilliseconds-phaseStarted;
        Trace("stage.failed",phase,provider,details);
    }
    [DllImport("ole32.dll", PreserveSig=false)] static extern void CoCreateInstance(ref Guid clsid,IntPtr outer,uint context,ref Guid iid,[MarshalAs(UnmanagedType.IDispatch)] out object instance);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool Process32FirstW(IntPtr snapshot,ref Entry entry);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool Process32NextW(IntPtr snapshot,ref Entry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Entry {
        public uint size,usage,pid;public UIntPtr heap;public uint module,threads,parent;public int priority;public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string file;
    }
    internal sealed class Identity { public Identity(){} public int pid;public int parent;public string name,started,image; }
    internal sealed class Registration { public string progid,process;public Guid clsid;public int registry_view; }
    static string Arg(string[] args, string name) { int n = Array.IndexOf(args, name); return n >= 0 && n + 1 < args.Length ? args[n + 1] : null; }
    static bool OfficeProcess(string name) { return String.Equals(name,"WINWORD",StringComparison.OrdinalIgnoreCase) || String.Equals(name,"wps",StringComparison.OrdinalIgnoreCase); }
    static Dictionary<string,object> Failure(string code) { return new Dictionary<string,object> { {"status","FAILED"},{"code",code} }; }
    static string VersionText(string value) { return value!=null && Regex.IsMatch(value,@"^[A-Za-z0-9. _()+-]{1,64}$")?value:null; }
    static Dictionary<string,object> InstallationHints() {
        var rows=new List<Dictionary<string,object>>();int denied=0;
        foreach(var hive in new[]{RegistryHive.CurrentUser,RegistryHive.LocalMachine})foreach(int bits in new[]{64,32})try {
            using(var root=RegistryKey.OpenBaseKey(hive,bits==64?RegistryView.Registry64:RegistryView.Registry32))
            using(var uninstall=root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall")) {
                if(uninstall==null)continue;
                foreach(string name in uninstall.GetSubKeyNames())try {
                    using(var key=uninstall.OpenSubKey(name)) {
                        string display=key==null?null:key.GetValue("DisplayName") as string;
                        if(display==null || !Regex.IsMatch(display,@"(?:\bWPS\b|Kingsoft|金山)",RegexOptions.IgnoreCase))continue;
                        // Installation hints are not COM-readiness claims. Avoid
                        // copying arbitrary registry labels into support logs.
                        var hint=new Dictionary<string,object>{{"scope",hive==RegistryHive.CurrentUser?"current_user":"local_machine"},{"registry_view",bits},{"installed_hint",true},{"display_name",Regex.IsMatch(display,@"\bWPS\b",RegexOptions.IgnoreCase)?"WPS":"Kingsoft"},{"display_version",VersionText(key.GetValue("DisplayVersion") as string)}};
                        rows.Add(hint);Trace("installation.hint","INSTALLATION_DISCOVERY","wps",hint);
                    }
                }catch(UnauthorizedAccessException){denied++;}catch(System.Security.SecurityException){denied++;}catch(IOException) { }
            }
        }catch(UnauthorizedAccessException){denied++;}catch(System.Security.SecurityException){denied++;}catch(IOException) { }
        var result=new Dictionary<string,object>{{"wps_installed_hint",rows.Count>0},{"hint_count",rows.Count},{"permission_denied_count",denied},{"hints",rows}};
        Complete(new Dictionary<string,object>{{"installed_hint",rows.Count>0},{"hint_count",rows.Count},{"permission_denied_count",denied}});
        return result;
    }
    static bool Cleanup(string owner) {
        var values=Json.Deserialize<List<Identity>>(File.ReadAllText(owner,Encoding.UTF8));
        bool cleaned=true;
        foreach(var value in values)try {
            using(Process process=Process.GetProcessById(value.pid)) {
                IntPtr held=process.Handle;
                if(OfficeProcess(process.ProcessName) && String.Equals(process.ProcessName,value.name,StringComparison.OrdinalIgnoreCase) && process.StartTime.ToUniversalTime().Ticks.ToString()==value.started && String.Equals(process.MainModule.FileName,value.image,StringComparison.OrdinalIgnoreCase)){process.Kill();cleaned=process.WaitForExit(1000)&&cleaned;}else cleaned=false;
            }
        } catch(ArgumentException) { } catch(InvalidOperationException) { }
        return cleaned;
    }
    static void Add(List<Dictionary<string,object>> rows,ref int characters,string kind,Dictionary<string,object> location,string raw) {
        string text=(raw??"").Trim('\r','\a','\n','\0',' ');
        if(text.Length==0)return;
        characters+=text.Length;
        if(rows.Count>=20000 || characters>2000000)throw new Exception("REQUIREMENT_OFFICE_LIMIT");
        rows.Add(new Dictionary<string,object> { {"kind",kind},{"location",location},{"text",text} });
    }
    static Dictionary<string,object> Collect(dynamic document,string provider) {
            var rows=new List<Dictionary<string,object>>();int characters=0;
            int count=document.Paragraphs.Count;
            Trace("extraction.progress","EXTRACT_DOCUMENT",currentProvider,new Dictionary<string,object>{{"paragraph_count",count}});
            for(int n=1;n<=count;n++) {
                dynamic paragraph=document.Paragraphs[n];
                if(!(bool)paragraph.Range.Information[12])Add(rows,ref characters,"paragraph",new Dictionary<string,object>{{"paragraph",n}},(string)paragraph.Range.Text);
            }
            int tables=document.Tables.Count;
            Trace("extraction.progress","EXTRACT_DOCUMENT",currentProvider,new Dictionary<string,object>{{"table_count",tables}});
            for(int t=1;t<=tables;t++) {
                dynamic table=document.Tables[t];int cells=table.Range.Cells.Count;
                for(int c=1;c<=cells;c++) {
                    dynamic cell=table.Range.Cells[c];
                    Add(rows,ref characters,"table_cell",new Dictionary<string,object>{{"table",t},{"row",(int)cell.RowIndex},{"cell",c}},(string)cell.Range.Text);
                }
            }
            if(rows.Count==0)throw new Exception("REQUIREMENT_OFFICE_EMPTY");
            Trace("extraction.progress","EXTRACT_DOCUMENT",currentProvider,new Dictionary<string,object>{{"segment_count",rows.Count},{"character_count",characters}});
            return new Dictionary<string,object>{{"status","PARTIAL"},{"provider",provider},{"segments",rows}};
    }
    internal static Registration Resolve(string progid,Func<int,string,string,string> value,List<Dictionary<string,object>> checks) {
        foreach(int bits in new[]{64,32}) {
            var check=new Dictionary<string,object>{{"progid",progid},{"registry_view",bits},{"status","not_found"}};checks.Add(check);
            try {
                string clsid=value(bits,progid+@"\CLSID","");
                if(clsid==null) {string current=value(bits,progid+@"\CurVer","");if(current!=null)clsid=value(bits,current+@"\CLSID","");}
                if(clsid==null)continue;
                Guid id=new Guid(clsid);check["status"]="server_missing";check["clsid"]=id.ToString("B");
                string key=@"CLSID\"+id.ToString("B")+@"\LocalServer32",command=value(bits,key,"");
                if(command==null)continue;
                string server=value(bits,key,"ServerExecutable")??command;
                Match match=Regex.Match(server,@"(?:^|[\\/])([^\\/""\s]+)\.exe(?:""|\s|$)",RegexOptions.IgnoreCase);
                if(!match.Success || !OfficeProcess(match.Groups[1].Value)){check["status"]="unrecognized_server";continue;}
                check["server_process"]=match.Groups[1].Value;
                Match executable=Regex.Match(server,@"^\s*""?(.+?\.exe)""?(?:\s|$)",RegexOptions.IgnoreCase);
                if(executable.Success) {
                    string file=Environment.ExpandEnvironmentVariables(executable.Groups[1].Value);
                    check["server_exists"]=File.Exists(file);
                    if(File.Exists(file))try{check["server_version"]=VersionText(FileVersionInfo.GetVersionInfo(file).FileVersion);}catch(IOException){}catch(UnauthorizedAccessException){}catch(System.Security.SecurityException){}catch(Win32Exception){}
                }
                check["status"]="registered";
                return new Registration{progid=progid,clsid=id,process=match.Groups[1].Value,registry_view=bits};
            }catch(UnauthorizedAccessException){check["status"]="permission_denied";throw;}
             catch(System.Security.SecurityException){check["status"]="permission_denied";throw;}
             catch(FormatException){check["status"]="registration_error";}
             finally{Trace("registration.checked","APPLICATION_REGISTRATION",progid,check);}
        }
        return null;
    }
    static string RegistryValue(int bits,string path,string name) {
        using(var root=RegistryKey.OpenBaseKey(RegistryHive.ClassesRoot,bits==64?RegistryView.Registry64:RegistryView.Registry32))
        using(var key=root.OpenSubKey(path))return key==null?null:key.GetValue(name,null,RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
    }
    static List<Identity> Processes(string name) {
        var parents=new Dictionary<int,int>();IntPtr snapshot=CreateToolhelp32Snapshot(2,0);
        if(snapshot==new IntPtr(-1))throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            var entry=new Entry{size=(uint)Marshal.SizeOf(typeof(Entry))};bool more=Process32FirstW(snapshot,ref entry);
            if(!more)throw new Win32Exception(Marshal.GetLastWin32Error());
            do {parents[(int)entry.pid]=(int)entry.parent;}while(Process32NextW(snapshot,ref entry));
        }finally{CloseHandle(snapshot);}
        var found=new List<Identity>();
        foreach(var p in Process.GetProcessesByName(name))using(p)try {
            found.Add(new Identity{pid=p.Id,parent=parents.ContainsKey(p.Id)?parents[p.Id]:-1,name=p.ProcessName,started=p.StartTime.ToUniversalTime().Ticks.ToString(),image=p.MainModule.FileName});
        }catch(InvalidOperationException) { }
        return found;
    }
    internal static List<Identity> OwnedGroup(List<Identity> before,List<Identity> after,int documents) {
        var earlier=new HashSet<string>(before.Select(p=>p.pid+":"+p.started));
        var created=after.Where(p=>!earlier.Contains(p.pid+":"+p.started)).ToList();
        var ids=new HashSet<int>(created.Select(p=>p.pid));
        if(created.Count==0 || created.Count(p=>!ids.Contains(p.parent))!=1 || documents!=0)throw new Exception("REQUIREMENT_OFFICE_BUSY");
        // Reject cycles or disconnected descendants, even if there is one root.
        var reached=new HashSet<int>(created.Where(p=>!ids.Contains(p.parent)).Select(p=>p.pid));
        bool changed;do {int old=reached.Count;foreach(var p in created)if(reached.Contains(p.parent))reached.Add(p.pid);changed=reached.Count!=old;}while(changed);
        if(reached.Count!=created.Count)throw new Exception("REQUIREMENT_OFFICE_BUSY");
        return created;
    }
    internal static void Secure(dynamic app) {
        app.AutomationSecurity=3;
        if(Convert.ToInt32(app.AutomationSecurity)!=3)throw new Exception("REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED");
    }
    static Dictionary<string,object> Read(string input,string owner,Registration registration) {
        dynamic app=null,document=null;bool owned=false;object priorLinks=null;string phase="CREATE_INSTANCE";
        var diagnostic=new Dictionary<string,object>{{"registry_view",registration.registry_view}};
        try {
            phase=Begin("PROCESS_SNAPSHOT",registration.progid);
            var before=Processes(registration.process);diagnostic["office_processes_before"]=before.Count;
            Complete(new Dictionary<string,object>{{"office_processes_before",before.Count}});
            phase=Begin("CREATE_INSTANCE",registration.progid);
            Guid clsid=registration.clsid,iid=new Guid("00020400-0000-0000-C000-000000000046");object instance;
            CoCreateInstance(ref clsid,IntPtr.Zero,4,ref iid,out instance);app=instance;
            Complete();phase=Begin("VERIFY_INSTANCE_OWNERSHIP",registration.progid);
            var after=Processes(registration.process);int count=app.Documents.Count;
            diagnostic["document_count"]=count;diagnostic["office_processes_after"]=after.Count;
            List<Identity> group;
            try{group=OwnedGroup(before,after,count);}catch{diagnostic["busy_reason"]="INDEPENDENT_EMPTY_PROCESS_GROUP_UNCONFIRMED";throw;}
            File.WriteAllText(owner,Json.Serialize(group),new UTF8Encoding(false));owned=true;
            diagnostic["owned_process_count"]=group.Count;
            Complete(new Dictionary<string,object>{{"office_processes_after",after.Count},{"document_count",count},{"owned_process_count",group.Count}});
            phase=Begin("READONLY_SECURITY",registration.progid);Secure(app);
            Complete();phase=Begin("BACKGROUND_SETTINGS",registration.progid);
            app.Visible=false;app.DisplayAlerts=0;
            Complete();phase=Begin("DISABLE_LINK_UPDATES",registration.progid);
            priorLinks=app.Options.UpdateLinksAtOpen;app.Options.UpdateLinksAtOpen=false;
            if(Convert.ToBoolean(app.Options.UpdateLinksAtOpen))throw new Exception("REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED");
            Complete();phase=Begin("OPEN_DOCUMENT",registration.progid);
            document=app.Documents.Open(input,false,true,false,"","",false,"","",0,0,false,false);
            Complete();phase=Begin("VERIFY_OPEN_DOCUMENT",registration.progid);
            if(!(bool)document.ReadOnly || !String.Equals(Path.GetFullPath((string)document.FullName),input,StringComparison.OrdinalIgnoreCase))throw new Exception("REQUIREMENT_OFFICE_PERMISSION_DENIED");
            Complete(new Dictionary<string,object>{{"read_only",true}});phase=Begin("EXTRACT_DOCUMENT",registration.progid);
            var result=Collect(document,String.Equals(registration.process,"wps",StringComparison.OrdinalIgnoreCase)?"wps":"microsoft-word");
            Complete(new Dictionary<string,object>{{"segment_count",((List<Dictionary<string,object>>)result["segments"]).Count}});
            result["diagnostic"]=diagnostic;return result;
        }catch(Exception error) {
            TraceError(error,phase,registration.progid);
            string code=error.Message;
            string[] allowed={"REQUIREMENT_OFFICE_BUSY","REQUIREMENT_OFFICE_PERMISSION_DENIED","REQUIREMENT_OFFICE_EMPTY","REQUIREMENT_OFFICE_LIMIT","REQUIREMENT_OFFICE_SAFE_MODE_UNSUPPORTED"};
            if(!allowed.Contains(code))code=error is UnauthorizedAccessException || error is System.Security.SecurityException || error.HResult==unchecked((int)0x80070005)?"REQUIREMENT_OFFICE_PERMISSION_DENIED":"REQUIREMENT_OFFICE_OPEN_FAILED";
            var result=Failure(code);result["phase"]=phase;result["provider"]=registration.progid;result["diagnostic"]=diagnostic;
            foreach(var field in SafeError(error))result[field.Key]=field.Value;
            return result;
        }finally {
            if(owned) {
                if(document!=null)try{Begin("CLOSE_DOCUMENT",registration.progid);document.Close(0);Complete();}catch(Exception error){TraceError(error,"CLOSE_DOCUMENT",registration.progid);}
                if(app!=null && priorLinks!=null)try{Begin("RESTORE_LINK_SETTING",registration.progid);app.Options.UpdateLinksAtOpen=priorLinks;Complete();}catch(Exception error){TraceError(error,"RESTORE_LINK_SETTING",registration.progid);}
                if(app!=null)try{Begin("QUIT_APPLICATION",registration.progid);app.Quit(0);Complete();}catch(Exception error){TraceError(error,"QUIT_APPLICATION",registration.progid);}
                // Do not start another candidate until this group is cleaned up.
                try{Begin("CLEANUP_OWNED_PROCESSES",registration.progid);bool cleaned=Cleanup(owner);diagnostic["cleanup_status"]=cleaned?"complete":"ownership_mismatch_or_still_running";if(cleaned)File.Delete(owner);Complete(new Dictionary<string,object>{{"cleanup_status",diagnostic["cleanup_status"]}});}catch(Exception error){diagnostic["cleanup_status"]="failed";TraceError(error,"CLEANUP_OWNED_PROCESSES",registration.progid);}
            } else {
                diagnostic["cleanup_status"]="not_owned_no_process_terminated";
                Trace("cleanup.skipped","CLEANUP_OWNED_PROCESSES",registration.progid,new Dictionary<string,object>{{"cleanup_status",diagnostic["cleanup_status"]}});
            }
            Begin("RELEASE_COM_OBJECTS",registration.progid);
            foreach(object value in new object[]{document,app})if(value!=null && Marshal.IsComObject(value))try{Marshal.FinalReleaseComObject(value);}catch(Exception error){TraceError(error,"RELEASE_COM_OBJECTS",registration.progid);}
            Complete();
        }
    }
    [STAThread]
    public static int Main(string[] args) {
        // A GUI-subsystem helper reads in the background. Write UTF-8 to
        // the inherited pipe without requiring an attached console.
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
        try {
            string command=args.Length>0?args[0]:"",owner=Arg(args,"--owner");
            ConfigureDiagnostics(Arg(args,"--diagnostics"),owner);
            Begin("INITIALIZE",currentProvider);
            Complete(new Dictionary<string,object>{{"process_bits",IntPtr.Size*8},{"os_bits",Environment.Is64BitOperatingSystem?64:32},{"clr_version",Environment.Version.ToString()},{"os_version",Environment.OSVersion.Version.ToString()}});
            if(command=="cleanup"){
                Begin("CLEANUP_OWNED_PROCESSES",currentProvider);bool cleaned=Cleanup(owner);
                Complete(new Dictionary<string,object>{{"cleanup_status",cleaned?"complete":"ownership_mismatch_or_still_running"}});return cleaned?0:1;
            }
            string provider=Arg(args,"--provider")??"auto";
            if(!new[]{"auto","word","wps"}.Contains(provider))throw new Exception("REQUIREMENT_OFFICE_OPEN_FAILED");
            Begin("INSTALLATION_DISCOVERY",provider);var installation=InstallationHints();
            Begin("APPLICATION_REGISTRATION",provider);
            var ids=new List<string>();
            if(provider!="wps"){ids.Add("Word.Application");}
            if(provider!="word"){ids.Add("KWPS.Application");ids.Add("WPS.Application");}
            var checks=new List<Dictionary<string,object>>();var registrations=new List<Registration>();var seen=new HashSet<Guid>();
            try {foreach(string id in ids){var r=Resolve(id,RegistryValue,checks);if(r!=null && seen.Add(r.clsid))registrations.Add(r);}}
            catch(UnauthorizedAccessException error){TraceError(error,"APPLICATION_REGISTRATION",provider);var denied=Failure("REQUIREMENT_OFFICE_PERMISSION_DENIED");denied["phase"]="APPLICATION_REGISTRATION";denied["checks"]=checks;denied["installation"]=installation;foreach(var field in SafeError(error))denied[field.Key]=field.Value;Console.WriteLine(Json.Serialize(denied));return 0;}
            catch(System.Security.SecurityException error){TraceError(error,"APPLICATION_REGISTRATION",provider);var denied=Failure("REQUIREMENT_OFFICE_PERMISSION_DENIED");denied["phase"]="APPLICATION_REGISTRATION";denied["checks"]=checks;denied["installation"]=installation;foreach(var field in SafeError(error))denied[field.Key]=field.Value;Console.WriteLine(Json.Serialize(denied));return 0;}
            Complete(new Dictionary<string,object>{{"count",registrations.Count},{"word",registrations.Any(r=>r.process.Equals("WINWORD",StringComparison.OrdinalIgnoreCase))},{"wps",registrations.Any(r=>r.process.Equals("wps",StringComparison.OrdinalIgnoreCase))}});
            if(command=="probe") {
                Console.WriteLine(Json.Serialize(new{word=registrations.Any(r=>r.process.Equals("WINWORD",StringComparison.OrdinalIgnoreCase)),wps=registrations.Any(r=>r.process.Equals("wps",StringComparison.OrdinalIgnoreCase)),process_bits=IntPtr.Size*8,checks=checks,installation=installation}));return 0;
            }
            Begin("VALIDATE_INPUT",provider);
            string input=Path.GetFullPath(Arg(args,"--input"));
            if(command!="read" || !File.Exists(input) || !String.Equals(Path.GetExtension(input),".docx",StringComparison.OrdinalIgnoreCase))throw new Exception("REQUIREMENT_OFFICE_OPEN_FAILED");
            Complete();
            Dictionary<string,object> result=Failure("REQUIREMENT_OFFICE_REQUIRED");result["phase"]="APPLICATION_REGISTRATION";
            var attempts=new List<Dictionary<string,object>>();
            foreach(var r in registrations) {
                result=Read(input,owner,r);
                var attempt=new Dictionary<string,object>{{"provider",r.progid},{"status",result["status"]}};
                foreach(string field in new[]{"code","phase","hresult","hresult_hex","error_type","error_summary","diagnostic"})if(result.ContainsKey(field))attempt[field]=result[field];
                attempts.Add(attempt);
                if(Convert.ToString(result["status"])=="PARTIAL" || (result.ContainsKey("code") && Convert.ToString(result["code"])=="REQUIREMENT_OFFICE_PERMISSION_DENIED"))break;
                if(File.Exists(owner))break;
            }
            result["checks"]=checks;
            result["attempts"]=attempts;result["installation"]=installation;
            Trace("process.finished","FINISHED",provider,new Dictionary<string,object>{{"status",result["status"]},{"count",attempts.Count}});
            Console.WriteLine(Json.Serialize(result));return 0;
        }catch(Exception error) {
            TraceError(error,currentPhase,currentProvider);
            var result=Failure("REQUIREMENT_OFFICE_OPEN_FAILED");result["phase"]=currentPhase;
            foreach(var field in SafeError(error))result[field.Key]=field.Value;
            Console.WriteLine(Json.Serialize(result));return args.Length>0 && args[0]=="cleanup"?1:0;
        }
    }
}

