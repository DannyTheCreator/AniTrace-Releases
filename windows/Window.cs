using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("放課後")]
[assembly: System.Reflection.AssemblyVersion("1.1.0.0")]

sealed class Window : Form {
    readonly WebView2 view = new WebView2();
    readonly Uri home;
    readonly string profile;
    readonly bool check;
    readonly bool reopen;
    readonly Process parent;
    readonly Timer timer = new Timer { Interval = 1500 };

    Window(string[] args) {
        home = new Uri(args[0]);
        profile = args[1];
        parent = Process.GetProcessById(int.Parse(args[2]));
        check = args.Length == 4;
        reopen = check && args[3] == "--check-reopen";
        Text = "放課後";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(15, 16, 20);
        StartPosition = FormStartPosition.CenterScreen;
        var screen = Screen.PrimaryScreen.WorkingArea;
        Size = new Size(Math.Min(1440, screen.Width), Math.Min(940, screen.Height));
        MinimumSize = new Size(680, 480);
        if (check) { Opacity = 0; ShowInTaskbar = false; Environment.ExitCode = 3; }
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        timer.Tick += (s,e) => { if (parent.HasExited) Close(); };
        timer.Start();
        Shown += Initialize;
    }

    async void Initialize(object sender, EventArgs e) {
        try {
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            if (check) {
                core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += (s, ev) => {
                    if (!home.IsBaseOf(new Uri(ev.Request.Uri)))
                        ev.Response = environment.CreateWebResourceResponse(null, 403, "Offline", "");
                };
            }
            core.NewWindowRequested += (s, ev) => {
                ev.Handled = true;
                Uri dest;
                if (!ev.IsUserInitiated || !Uri.TryCreate(ev.Uri, UriKind.Absolute, out dest)) return;
                if (dest.Scheme == "https" || dest == new Uri(home, "lucide-LICENSE") ||
                    dest == new Uri(home, "licenses.txt")) {
                    try { Process.Start(new ProcessStartInfo(dest.AbsoluteUri) { UseShellExecute = true }); }
                    catch { MessageBox.Show(this, "未能打开默认浏览器。", Text); }
                }
            };
            core.NavigationStarting += (s, ev) => {
                Uri dest;
                ev.Cancel = !Uri.TryCreate(ev.Uri, UriKind.Absolute, out dest) ||
                    !(home.IsBaseOf(dest) || dest.Scheme == "magnet");
            };
            core.DownloadStarting += async (s, ev) => {
                using (var pending = ev.GetDeferral())
                using (var dialog = new SaveFileDialog()) {
                    await Task.Yield();
                    dialog.FileName = Path.GetFileName(ev.ResultFilePath);
                    bool png = string.Equals(Path.GetExtension(dialog.FileName), ".png", StringComparison.OrdinalIgnoreCase);
                    dialog.Filter = png ? "PNG 图片 (*.png)|*.png" : Text + "备份 (*.json)|*.json";
                    dialog.DefaultExt = png ? "png" : "json";
                    if (dialog.ShowDialog(this) == DialogResult.OK) ev.ResultFilePath = dialog.FileName;
                    else ev.Cancel = true;
                    ev.Handled = true;
                }
            };
            core.Navigate(home.AbsoluteUri);
            if (check) {
                await Verify(core);
                Environment.ExitCode = 0;
                Close();
            }
        } catch (WebView2RuntimeNotFoundException) {
            Environment.ExitCode = 2;
            Close();
        } catch (Exception ex) {
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(profile), "window.log"), ex.ToString());
            Environment.ExitCode = 4;
            Close();
        }
    }

    // Exercise the actual bundled page, HTTP save, and reload in an isolated profile.
    async Task Verify(CoreWebView2 core) {
        for (int pass = reopen ? 1 : 0; pass < 2; pass++) {
            bool ready = false;
            for (int i = 0; i < 100; i++) {
                await Task.Delay(200);
                string test = pass == 0 ?
                    "!!document.querySelector('html[data-desktop] .spotlight h1') && all.length>8000 && Object.keys(records).length===0" :
                    "!window.beforeReload && !!document.querySelector('.spotlight h1') && records['400602']?.progress===3";
                if (await core.ExecuteScriptAsync(test) == "true") { ready = true; break; }
            }
            if (!ready) throw new Exception("Page check failed: " + pass);
            if (pass == 0) {
                await core.ExecuteScriptAsync("window.beforeReload=true;save({'400602':{status:'watch',progress:3,score:8}},'test').then(()=>location.reload())");
            }
        }
    }

    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new Window(args)) Application.Run(window);
        return Environment.ExitCode;
    }
}
