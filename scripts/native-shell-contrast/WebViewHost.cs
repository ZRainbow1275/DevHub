using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class AppearanceWindow : Form
{
    private const string Origin = "https://devhub-appearance.example";
    private const string Page = Origin + "/index.html";
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 4096, RecursionLimit = 8 };
    private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    private readonly string stage;
    private readonly string phase;
    private readonly string statePath;

    private AppearanceWindow(string stage, string phase)
    {
        this.stage = stage;
        this.phase = phase;
        statePath = Path.Combine(stage, "paired-run-r2", "webview2", "appearance.json");
        Text = "DevHub - Appearance (WebView2)";
        ClientSize = new Size(1000, 760);
        AutoScaleMode = AutoScaleMode.None;
        Controls.Add(view);
        Shown += Start;
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 1 || (args[0] != "first" && args[0] != "reopen")) return 2;
        string root = Directory.GetParent(AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar)).FullName;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var window = new AppearanceWindow(root, args[0])) Application.Run(window);
        return Environment.ExitCode;
    }

    private static bool ValidState(Dictionary<string, object> value)
    {
        return value != null && value.Count == 4
            && Allowed(value, "palette", "constructivism", "modern-light", "warm-light", "cyberpunk", "swiss", "dark", "light")
            && Allowed(value, "density", "compact", "standard", "comfortable")
            && Allowed(value, "radiusFamily", "sharp", "soft", "round")
            && Allowed(value, "motionLevel", "reduced", "balanced", "expressive");
    }

    private static bool Allowed(Dictionary<string, object> value, string key, params string[] options)
    {
        object entry;
        return value.TryGetValue(key, out entry) && options.Contains(entry as string, StringComparer.Ordinal);
    }

    private Dictionary<string, object> ReadState()
    {
        var info = new FileInfo(statePath);
        if (!info.Exists || info.Length > json.MaxJsonLength || (info.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new IOException("appearance file");
        var state = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(statePath));
        if (!ValidState(state)) throw new InvalidDataException("appearance schema");
        return state;
    }

    private void SaveState(Dictionary<string, object> state)
    {
        ReadState();
        string temp = statePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            byte[] body = Encoding.UTF8.GetBytes(json.Serialize(state) + "\n");
            stream.Write(body, 0, body.Length);
            stream.Flush(true);
        }
        File.Replace(temp, statePath, null);
    }

    private void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (e.Source != Page || view.Source.AbsoluteUri != Page) return;
        int id = 0;
        try
        {
            var command = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
            object rawId, rawKind, rawState;
            if (command == null || !command.TryGetValue("id", out rawId) || !(rawId is int)
                || (id = (int)rawId) < 1 || !command.TryGetValue("kind", out rawKind))
                return;
            string kind = rawKind as string;
            if (kind == "save" && command.Count == 3 && command.TryGetValue("state", out rawState))
            {
                var state = rawState as Dictionary<string, object>;
                if (!ValidState(state)) throw new InvalidDataException("appearance schema");
                SaveState(state);
            }
            else if (kind != "get" || command.Count != 2) throw new InvalidDataException("appearance command");
            view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { id = id, ok = true, state = ReadState() }));
        }
        catch (Exception)
        {
            if (id > 0) view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { id = id, ok = false }));
        }
    }

    private async void Start(object sender, EventArgs args)
    {
        try
        {
            ReadState();
            string profile = Path.Combine(Path.GetDirectoryName(statePath), "profile");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile,
                new CoreWebView2EnvironmentOptions("--disable-background-networking"));
            var browserExited = new TaskCompletionSource<CoreWebView2BrowserProcessExitKind>();
            environment.BrowserProcessExited += (_, e) => browserExited.TrySetResult(e.BrowserProcessExitKind);
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.NavigationStarting += (_, e) => e.Cancel = e.Uri != Page;
            core.FrameNavigationStarting += (_, e) => e.Cancel = true;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) =>
            {
                if (!e.Request.Uri.StartsWith(Origin + "/", StringComparison.Ordinal))
                    e.Response = environment.CreateWebResourceResponse(null, 403, "Blocked", "");
            };
            core.SetVirtualHostNameToFolderMapping("devhub-appearance.example",
                Path.Combine(stage, "renderer-r1"), CoreWebView2HostResourceAccessKind.Deny);
            core.WebMessageReceived += Receive;
            var completed = new TaskCompletionSource<bool>();
            core.NavigationCompleted += (_, e) => completed.TrySetResult(e.IsSuccess);
            core.Navigate(Page);
            if (await Task.WhenAny(completed.Task, Task.Delay(10000)) != completed.Task || !await completed.Task)
                throw new InvalidOperationException("navigation");
            await core.ExecuteScriptAsync("window.__contrastPhase=" + json.Serialize(phase) + ";\n" +
                File.ReadAllText(Path.Combine(stage, "scenario-r2.js")) + ";void 0");
            var idleReported = false;
            var result = (Dictionary<string, object>)null;
            for (int i = 0; i < 280 && result == null; i++)
            {
                string observed = await core.ExecuteScriptAsync("({idle:!!window.__contrastIdleStarted,result:window.__contrastResult||null})");
                var frame = json.Deserialize<Dictionary<string, object>>(observed);
                if (!idleReported && Object.Equals(frame["idle"], true))
                {
                    Console.WriteLine("{\"event\":\"idle-start\"}");
                    idleReported = true;
                }
                result = frame["result"] as Dictionary<string, object>;
                if (result == null) await Task.Delay(125);
            }
            object ok;
            if (result == null || !result.TryGetValue("ok", out ok) || !Object.Equals(ok, true))
            {
                Console.Error.WriteLine(json.Serialize(result));
                Environment.ExitCode = 1;
                Close();
                return;
            }
            if (phase == "reopen")
            {
                using (var image = new FileStream(Path.Combine(Path.GetDirectoryName(statePath), "light.png"), FileMode.CreateNew))
                    await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, image);
            }
            var processes = environment.GetProcessInfos().Select(p => new { pid = p.ProcessId, kind = p.Kind.ToString() }).ToArray();
            Console.WriteLine(json.Serialize(new { engine = "webview2", version = environment.BrowserVersionString, result = result, processes = processes }));
            await Task.Delay(350);
            view.Dispose();
            if (await Task.WhenAny(browserExited.Task, Task.Delay(9000)) != browserExited.Task
                || await browserExited.Task != CoreWebView2BrowserProcessExitKind.Normal)
                throw new InvalidOperationException("WebView2 did not close normally after disposal");
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            Environment.ExitCode = 1;
        }
        finally
        {
            if (!IsDisposed) Close();
        }
    }
}
