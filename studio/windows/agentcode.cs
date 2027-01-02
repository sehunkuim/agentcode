using System;
using System.IO;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("agentcode")]
[assembly: AssemblyProduct("agentcode")]
[assembly: AssemblyVersion("0.1.13.0")]
[assembly: AssemblyFileVersion("0.1.13.0")]
class Agentcode : Form {
    readonly WebView2 view = new WebView2();
    readonly Label progress = new Label {
        AutoSize=false,Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,
        Text="AgentCode 시작 중…",ForeColor=Color.Silver
    };
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"agentcode");
    readonly bool verify;
    readonly bool verifyTheme;
    const string origin = "http://127.0.0.1:4173";
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hwnd,int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd,int attribute,ref int value,int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd,int attribute,out int value,int size);
    const int UseDarkMode=20, CaptionColor=35, CaptionTextColor=36;
    int background=-1, foreground=-1, themeUpdates;
    bool customCaption;
    string ThemeFile { get { return Path.Combine(data,"caption.txt"); } }

    // Watch the rendered VS Code title bar, including custom themes and inactive window colors.
    const string WatchCaption=@"(() => {
        if (window !== window.top || location.origin !== 'http://127.0.0.1:4173') return;
        window.agentcodeNativeZoom=true;
        window.agentcodeNativeBrowser=true;
        window.agentcodeWheelLocked=true;
        const rgb = (value, base) => {
            const parts = value.match(/[\d.]+/g)?.map(Number);
            if (!value.startsWith('rgb') || !parts || parts.length < 3) return base;
            const alpha = parts[3] ?? 1;
            return base.map((channel, i) => Math.round(channel*(1-alpha)+parts[i]*alpha));
        };
        const ref = ([r,g,b]) => r | (g<<8) | (b<<16);
        const init = () => {
            const host=document.getElementById('workbench');
            if (!host) return;
            let last;
            const attach = () => {
                const title=host.querySelector('.monaco-workbench .part.titlebar');
                if (!title) return;
                waiting.disconnect();
                const read = () => {
                    const style = getComputedStyle(title);
                    const dark = !!title.closest('.vs-dark,.hc-black');
                    const bg = rgb(style.backgroundColor, dark ? [24,24,24] : [245,245,245]);
                    const fg = rgb(style.color, bg);
                    const message = 'agentcode.caption:'+ref(bg)+':'+ref(fg);
                    if (message !== last) {
                        last = message;
                        window.chrome.webview.postMessage(message);
                    }
                };
                const listener = new MutationObserver(read);
                listener.observe(title,{attributeFilter:['style','class']});
                listener.observe(title.closest('.monaco-workbench'),{attributeFilter:['style','class']});
                read();
            };
            const waiting=new MutationObserver(attach);
            waiting.observe(host,{childList:true,subtree:true});
            attach();
        };
        document.addEventListener('DOMContentLoaded',init,{once:true});
    })();";

    static bool Dark(int color) {
        var c=ColorTranslator.FromWin32(color);
        return c.R*299+c.G*587+c.B*114<128000;
    }
    void ApplyCaption(int bg,int fg) {
        int mode=Dark(bg)?1:0;
        if(DwmSetWindowAttribute(Handle,UseDarkMode,ref mode,4)!=0)
            DwmSetWindowAttribute(Handle,19,ref mode,4);
        int surface=SystemInformation.HighContrast ? -1 : bg;
        int text=SystemInformation.HighContrast ? -1 : fg;
        customCaption=DwmSetWindowAttribute(Handle,CaptionColor,ref surface,4)==0;
        customCaption&=DwmSetWindowAttribute(Handle,CaptionTextColor,ref text,4)==0;
        background=bg; foreground=fg;
        BackColor=ColorTranslator.FromWin32(bg);
        progress.ForeColor=ColorTranslator.FromWin32(fg);
        view.DefaultBackgroundColor=BackColor;
    }
    bool ReadCaption(string message) {
        if(message==null || message.Length>48)return false;
        var parts=message.Split(':');
        int bg,fg;
        if(parts.Length!=3 || parts[0]!="agentcode.caption" ||
           !Int32.TryParse(parts[1],out bg) || !Int32.TryParse(parts[2],out fg) ||
           bg<0 || bg>0xffffff || fg<0 || fg>0xffffff)return false;
        ApplyCaption(bg,fg);
        return true;
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        if(background>=0){ApplyCaption(background,foreground);return;}
        try {
            if(!verify && File.Exists(ThemeFile) && ReadCaption(File.ReadAllText(ThemeFile)))return;
        }catch(IOException){}catch(UnauthorizedAccessException){}
        ApplyCaption(0x181818,0xe6e6e6);
    }
    // A separate top-level WebView keeps the site's frame policy intact.
    // No IDE scripts, cookies, native messages or host objects in this profile.
    sealed class Preview {
        public readonly WebView2 Browser = new WebView2();
        public string Url;
        public int[] Area;
        public bool Ready;
    }
    readonly Dictionary<Guid,Preview> previews = new Dictionary<Guid,Preview>();
    static bool LoopbackPage(string value) {
        Uri url;
        if(!Uri.TryCreate(value,UriKind.Absolute,out url) || url.UserInfo.Length!=0 ||
           (url.Scheme!="http" && url.Scheme!="https"))return false;
        return url.Host=="127.0.0.1" || url.Host=="localhost" || url.Host=="[::1]";
    }
    void PlacePreview(Preview p) {
        var box=p.Area;
        if(box==null || !p.Ready || view.Width==0 || view.Height==0){p.Browser.Hide();return;}
        var bounds=Rectangle.FromLTRB(
            view.Left+(int)Math.Ceiling(box[0]*view.Width/100000.0),
            view.Top+(int)Math.Ceiling(box[1]*view.Height/100000.0),
            view.Left+(int)Math.Floor(box[2]*view.Width/100000.0),
            view.Top+(int)Math.Floor(box[3]*view.Height/100000.0));
        if(bounds.Width<10 || bounds.Height<10){p.Browser.Hide();return;}
        p.Browser.Bounds=bounds;
        p.Browser.Show();
        p.Browser.BringToFront();
    }
    void ClosePreview(Guid id) {
        Preview p;
        if(!previews.TryGetValue(id,out p))return;
        previews.Remove(id);
        p.Browser.Dispose();
    }
    void ClosePreviews() {
        foreach(var id in new List<Guid>(previews.Keys))ClosePreview(id);
    }
    void SendLocation(Guid id,string url) {
        if(!view.IsDisposed && view.CoreWebView2!=null)
            view.CoreWebView2.PostWebMessageAsString("agentcode.browser|"+id+"|"+url);
    }
    async void BrowserMessage(string message) {
        var parts=message.Split(new[]{'|'},4);
        Guid id;
        if(parts.Length!=4 || !Guid.TryParseExact(parts[1],"D",out id))return;
        string action=parts[2], value=parts[3];
        Preview p;
        previews.TryGetValue(id,out p);
        try {
            if(action=="open" || action=="reload"){
                if(value.Length>8192 || !LoopbackPage(value))return;
                if(p!=null){
                    p.Url=value;
                    if(!p.Ready)return;
                    var page=p.Browser.CoreWebView2;
                    if(action=="reload" && page.Source==value)page.Reload();
                    else page.Navigate(value);
                    return;
                }
                p=new Preview{Url=value};
                previews.Add(id,p);
                var browser=p.Browser;
                browser.Visible=false;
                browser.DefaultBackgroundColor=BackColor;
                Controls.Add(browser);
                var env=view.CoreWebView2.Environment;
                var options=env.CreateCoreWebView2ControllerOptions();
                options.ProfileName="LoopbackPreview";
                options.IsInPrivateModeEnabled=true;
                await browser.EnsureCoreWebView2Async(env,options);
                if(browser.IsDisposed || view.IsDisposed)return;
                var core=browser.CoreWebView2;
                core.Settings.IsWebMessageEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.IsStatusBarEnabled=false;
                core.NavigationStarting+=(s,a)=>{
                    if(LoopbackPage(a.Uri))return;
                    a.Cancel=true;
                    if(a.IsUserInitiated && !a.IsRedirected)External(a.Uri);
                };
                core.NewWindowRequested+=(s,a)=>{
                    a.Handled=true;
                    if(a.IsUserInitiated)External(a.Uri);
                };
                core.SourceChanged+=(s,a)=>{
                    if(!browser.IsDisposed && LoopbackPage(core.Source))SendLocation(id,core.Source);
                };
                p.Ready=true;
                core.Navigate(p.Url);
                PlacePreview(p);
                return;
            }
            if(p==null)return;
            if(action=="close"){ClosePreview(id);return;}
            if(action=="hide"){p.Area=null;p.Browser.Hide();return;}
            if(action=="bounds"){
                var coords=value.Split(',');
                if(coords.Length!=4)return;
                var box=new int[4];
                for(int i=0;i<4;i++)
                    if(!Int32.TryParse(coords[i],out box[i]) || box[i]<0 || box[i]>100000)return;
                p.Area=box;
                PlacePreview(p);
                return;
            }
            if(!p.Ready)return;
            var target=p.Browser.CoreWebView2;
            if(action=="back" && target.CanGoBack)target.GoBack();
            if(action=="forward" && target.CanGoForward)target.GoForward();
            if(action=="focus" && p.Browser.Visible)p.Browser.Focus();
        }catch(Exception){
            if(p==null || p.Browser.IsDisposed || view.IsDisposed)return;
            ClosePreview(id);
            SendLocation(id,"");
        }
    }

    void CaptionMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e) {
        if(e.Source!=origin+"/")return;
        string message;
        try {message=e.TryGetWebMessageAsString();}catch(ArgumentException){return;}
        if(message!=null && message.StartsWith("agentcode.browser|",StringComparison.Ordinal)){
            BrowserMessage(message);
            return;
        }
        if(message!=null && message.StartsWith("agentcode.zoom:",StringComparison.Ordinal)){
            int percent;
            if(Int32.TryParse(message.Substring("agentcode.zoom:".Length),out percent) && percent>=50 && percent<=200)
                view.ZoomFactor=percent/100.0;
            return;
        }
        if(!ReadCaption(message))return;
        if(themeUpdates++==0)progress.Hide();
        if(verify)return;
        try {File.WriteAllText(ThemeFile,message);}catch(IOException){}catch(UnauthorizedAccessException){}
    }

    Agentcode(bool test,bool testTheme) {
        verify=test;
        verifyTheme=testTheme;
        Text="agentcode";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor=Color.FromArgb(21,22,25);
        StartPosition=FormStartPosition.CenterScreen;
        Size=new Size(1350,850);
        MinimumSize=new Size(800,500);
        if(test){Opacity=0;ShowInTaskbar=false;}
        else WindowState=FormWindowState.Maximized;
        view.Dock=DockStyle.Fill;
        view.DefaultBackgroundColor=BackColor;
        Controls.Add(view);
        Controls.Add(progress);
        progress.BringToFront();
        view.Resize+=(s,a)=>{foreach(var p in previews.Values)PlacePreview(p);};
        FormClosed+=(s,a)=>ClosePreviews();
        Shown+=Start;
    }
    async Task Backend() {
        var info=new ProcessStartInfo(Path.Combine(root,"node.exe"),"launch.mjs");
        info.WorkingDirectory=Path.Combine(root,"studio");
        info.UseShellExecute=false;info.CreateNoWindow=true;info.RedirectStandardError=true;
        using(var p=Process.Start(info)){
            var err=p.StandardError.ReadToEndAsync();
            await Task.Run(()=>p.WaitForExit());
            if(p.ExitCode!=0)throw new Exception(await err);
        }
    }
    static void External(string url) {
        Uri uri;
        if(Uri.TryCreate(url,UriKind.Absolute,out uri) && (uri.Scheme=="https" || uri.Scheme=="http"))
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});
    }
    async void Start(object sender, EventArgs e) {
        try {
            Directory.CreateDirectory(data);
            progress.Text="AgentCode 서비스에 연결하는 중…";
            await Backend();
            if(IsDisposed || Disposing)return;
            progress.Text="편집기를 여는 중…";
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(data,"WebView2"));
            if(verifyTheme || (verify && Array.IndexOf(Environment.GetCommandLineArgs(),"--verify-zoom")>=0)){
                var options=env.CreateCoreWebView2ControllerOptions();
                options.ProfileName="CaptionTest";
                options.IsInPrivateModeEnabled=true;
                await view.EnsureCoreWebView2Async(env,options);
            }else await view.EnsureCoreWebView2Async(env);
            var core=view.CoreWebView2;
            core.WebMessageReceived+=CaptionMessage;
            await core.AddScriptToExecuteOnDocumentCreatedAsync(WatchCaption);
            // Only the explicit keyboard commands in client.js may zoom the IDE.
            // WebView2 otherwise handles Ctrl+wheel, including over embedded content.
            core.Settings.IsZoomControlEnabled=false;
            core.Settings.IsStatusBarEnabled=false;
            core.Settings.AreBrowserAcceleratorKeysEnabled=false;
            core.NavigationStarting+=(s,a)=>{
                if(!a.Uri.StartsWith(origin+"/",StringComparison.OrdinalIgnoreCase)){a.Cancel=true;External(a.Uri);}
                else ClosePreviews();
            };
            core.NewWindowRequested+=(s,a)=>{
                a.Handled=true;
                if(a.Uri.StartsWith("blob:"+origin+"/")){a.Handled=false;return;}
                External(a.Uri);
            };
            core.DocumentTitleChanged+=(s,a)=>{
                var title=core.DocumentTitle;
                Text=String.IsNullOrWhiteSpace(title) ? "agentcode" :
                    (title.Contains("agentcode")?title:title+" — agentcode");
            };
            // Never cover the IDE if the title bar is hidden or replaced by a theme.
            core.DOMContentLoaded+=(s,a)=>progress.Hide();
            core.NavigationCompleted+=(s,a)=>progress.Hide();
            core.Navigate(origin+"/");
            if(verify){
                string state="";
                for(int i=0;i<90;i++){
                    await Task.Delay(300);
                    var ok=await core.ExecuteScriptAsync("!!(document.querySelector('.monaco-workbench') && document.querySelector('#draft') && document.querySelector('#hostList svg') && document.querySelector('#state').textContent.indexOf('Connecting')===-1)");
                    if(ok=="true" && themeUpdates>0){
                        var result="PASS "+Text+" "+core.Source;
                        if(verifyTheme)result+=await CheckTheme(core);
                        if(Array.IndexOf(Environment.GetCommandLineArgs(),"--verify-zoom")>=0){
                            if(core.Settings.IsZoomControlEnabled)throw new Exception("Native mouse wheel zoom is enabled");
                            foreach(int target in new int[]{110,100,90,100}){
                                string key=target==110?"Equal":target==90?"Minus":"Digit0";
                                await core.ExecuteScriptAsync("document.getElementById('draft').dispatchEvent(new KeyboardEvent('keydown',{code:'"+key+"',ctrlKey:true,bubbles:true,cancelable:true}))");
                                for(int j=0;j<30 && Math.Abs(view.ZoomFactor-target/100.0)>.01;j++)await Task.Delay(50);
                                if(Math.Abs(view.ZoomFactor-target/100.0)>.01)throw new Exception("Zoom mismatch: "+view.ZoomFactor);
                            }
                            result+=" zoom PASS";
                        }
                        File.WriteAllText(Path.Combine(data,"verify.log"),result);
                        Close();return;
                    }
                    if(i%10==9)state=await core.ExecuteScriptAsync("JSON.stringify({ready:document.readyState,editor:!!document.querySelector('.monaco-workbench'),draft:!!document.querySelector('#draft'),icons:!!document.querySelector('#hostList svg'),status:document.querySelector('#state')?.textContent,error:document.querySelector('#notice')?.textContent.slice(0,120)})");
                }
                throw new Exception("Timed out opening the workbench "+state+" caption events: "+themeUpdates);
            }
            view.Focus();
        }catch(Exception ex){
            Environment.ExitCode=1;
            File.WriteAllText(Path.Combine(data,verify?"verify.log":"startup.log"),ex.ToString());
            if(!verify)MessageBox.Show(ex.Message,"agentcode",MessageBoxButtons.OK,MessageBoxIcon.Error);
            Close();
        }
    }
    async Task<string> CheckTheme(CoreWebView2 core){
        string result="";
        for(int i=0;i<3;i++){
            bool before=Dark(background);
            if(i>0){
                await core.ExecuteScriptAsync("void window.commands.executeCommand('workbench.action.toggleLightDarkThemes')");
                for(int j=0;j<60 && Dark(background)==before;j++)await Task.Delay(150);
                if(Dark(background)==before)throw new Exception("Caption did not switch."+result);
            }
            int mode;
            if(!customCaption || DwmGetWindowAttribute(Handle,UseDarkMode,out mode,4)!=0 || (mode!=0)!=Dark(background))
                throw new Exception("Unexpected native caption mode.");
            result+="\n"+(mode!=0?"dark":"light")+" "+ColorTranslator.ToHtml(ColorTranslator.FromWin32(background))+" "+ColorTranslator.ToHtml(ColorTranslator.FromWin32(foreground));
        }
        return result;
    }
    // A second click can arrive before the first process creates its window or
    // while it is shutting down. In the latter case take ownership and start.
    static bool OwnDesktop(Mutex guard) {
        var current=Process.GetCurrentProcess();
        for(int attempt=0;attempt<50;attempt++){
            try {
                if(guard.WaitOne(attempt==0?0:100))return true;
            }catch(AbandonedMutexException){return true;}
            foreach(var candidate in Process.GetProcessesByName(current.ProcessName)){
                using(candidate){
                    try {
                        if(candidate.Id==current.Id || candidate.SessionId!=current.SessionId)continue;
                        var window=candidate.MainWindowHandle;
                        if(window==IntPtr.Zero || !IsWindowVisible(window))continue;
                        if(IsIconic(window)){
                            ShowWindowAsync(window,9); // SW_RESTORE
                            for(int i=0;i<20 && IsIconic(window);i++)Thread.Sleep(25);
                        }
                        var popup=GetLastActivePopup(window);
                        SetForegroundWindow(IsWindowVisible(popup)?popup:window);
                        return false;
                    }catch(InvalidOperationException){ /* window closed during enumeration */ }
                    catch(System.ComponentModel.Win32Exception){ /* process already exited */ }
                }
            }
        }
        MessageBox.Show("AgentCode 창을 아직 열지 못했습니다. 잠시 후 다시 실행해 주세요.",
            "agentcode",MessageBoxButtons.OK,MessageBoxIcon.Information);
        return false;
    }
    [STAThread] static void Main(string[] args) {
        bool testTheme=Array.IndexOf(args,"--verify-theme")>=0;
        bool test=testTheme||Array.IndexOf(args,"--verify")>=0;
        bool created;
        using(var guard=new Mutex(true,@"Local\agentcode.desktop"+(test?".verify":""),out created)){
            if(!created && (test || !OwnDesktop(guard)))return;
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Agentcode(test,testTheme));
        }
    }
}
