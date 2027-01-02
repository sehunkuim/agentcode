using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;
using System.Diagnostics;
using System.Threading.Tasks;

[assembly: AssemblyTitle("agentcode Setup")]
[assembly: AssemblyProduct("agentcode")]
[assembly: AssemblyVersion("0.1.13.0")]
class Setup {
    const string title="agentcode Setup";
    static void Unpack(string folder) {
        if(Directory.Exists(folder))throw new IOException("이미 설치 폴더가 있습니다. 기존 파일은 변경하지 않았습니다.\n"+folder);
        Directory.CreateDirectory(folder);
        using(var data=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using(var zip=new ZipArchive(data,ZipArchiveMode.Read)){
            zip.ExtractToDirectory(folder);
        }
        foreach(string file in new[]{"agentcode.exe","node.exe","studio/launch.mjs","studio/install.json","host/out/server-main.js","studio/dist/out/app.js","WebView2Loader.dll"})
            if(!File.Exists(Path.Combine(folder,file)))throw new IOException("Missing file: "+file);
    }
    static void Link(string install, Environment.SpecialFolder where) {
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        var location=Environment.GetFolderPath(where);
        if(string.IsNullOrEmpty(location))return;
        dynamic shortcut=shell.CreateShortcut(Path.Combine(location,"agentcode.lnk"));
        shortcut.TargetPath=Path.Combine(install,"agentcode.exe");
        shortcut.WorkingDirectory=install;
        shortcut.IconLocation=Path.Combine(install,"agentcode.ico")+",0";
        shortcut.Save();
    }
    [STAThread] static int Main(string[] args){
        bool verify=args.Length==1 && args[0]=="--verify";
        try {
            if(!Environment.Is64BitOperatingSystem)throw new Exception("Windows x64 is required.");
            if(verify){
                Unpack(Path.Combine(Environment.CurrentDirectory,"setup-check-"+Process.GetCurrentProcess().Id));
                return 0;
            }
            Application.EnableVisualStyles();
            var install=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","agentcode");
            if(Directory.Exists(install))throw new IOException("이미 설치된 폴더가 있습니다. 기존 설치는 변경하지 않았습니다.\n"+install);
            using(var form=new Form()){
                form.Text=title;
                form.ClientSize=new System.Drawing.Size(480,245);
                form.StartPosition=FormStartPosition.CenterScreen;
                form.FormBorderStyle=FormBorderStyle.FixedDialog;
                form.MaximizeBox=false;
                form.Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                var label=new Label{Left=22,Top=20,Width=438,Height=116,Text="agentcode   /   Windows x64\n\n설치 위치   "+install+"\n\nPython 3.11 이상 (PATH 등록), Git, WebView2가 필요합니다.\n사용할 AI CLI는 직접 설치하고 본인 계정으로 로그인하세요."};
                var extras=new CheckBox{Left=22,Top=137,Width=436,Height=40,Text="Python 및 Jupyter 확장과 커널도 설치 (인터넷 필요)"};
                var button=new Button{Text="설치",Left=346,Top=190,Height=32,Width=108};
                form.Controls.AddRange(new Control[]{label,extras,button});
                bool busy=false;
                form.FormClosing+=(s,e)=>{if(busy)e.Cancel=true;};
                button.Click+=async(s,e)=>{
                    busy=true;
                    button.Enabled=extras.Enabled=false;
                    button.Text="설치 중...";
                    try{
                        var staging=install+".install-"+Guid.NewGuid().ToString("N").Substring(0,8);
                        await Task.Run(()=>Unpack(staging));
                        Directory.Move(staging,install);
                        Link(install,Environment.SpecialFolder.DesktopDirectory);
                        Link(install,Environment.SpecialFolder.Programs);
                        string note="설치 완료. 바탕 화면에서 agentcode를 실행하세요.";
                        if(extras.Checked){
                            label.Text="Python 및 Jupyter 설치 중입니다.\n인터넷 연결에 따라 몇 분 걸릴 수 있습니다.";
                            try{
                                using(var process=Process.Start(new ProcessStartInfo(Path.Combine(install,"node.exe"),"studio\\setup-jupyter.mjs"){WorkingDirectory=install,UseShellExecute=false,CreateNoWindow=true})){
                                    await Task.Run(()=>process.WaitForExit());
                                    if(process.ExitCode!=0)throw new Exception();
                                }
                            }catch{
                                note+="\n\nJupyter 추가 설치 실패. Python과 인터넷 연결을 확인하고 다음 파일로 다시 시도하세요.\n"+Path.Combine(install,"Setup-Jupyter.cmd");
                            }
                        }
                        MessageBox.Show(form,note,title);
                    }catch(Exception err){Environment.ExitCode=1;MessageBox.Show(form,err.Message,title,MessageBoxButtons.OK,MessageBoxIcon.Error);}
                    finally{busy=false;form.Close();}
                };
                Application.Run(form);
            }
            return Environment.ExitCode;
        }catch(Exception err){
            if(verify)File.WriteAllText("share-verify.log",err.ToString());
            else MessageBox.Show(err.Message,title);
            return 1;
        }
    }
}

