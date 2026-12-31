using Microsoft.Win32.SafeHandles;
using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

internal sealed class ResidentTray : NativeWindow, IDisposable
{
    private const int Callback = 0x80F1, LeftDoubleClick = 0x0203, RightUp = 0x0205;
    private const uint IconId = 1;
    private const long ReadyTimeout = 10000, UnixEpochFileTime = 116444736000000000L;
    private readonly uint taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    private readonly string executable;
    private readonly EventWaitHandle activate;
    private readonly Icon icon;
    private readonly bool monitorMode;
    private readonly Timer timer = new Timer { Interval = 250 };
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private TrayData data;
    private bool registered, choosingMenu;
    private long nextSample;
    private Process child;
    private bool monitorChild, monitorTimedOut, monitorCloseRequested;
    private EventWaitHandle show, quit, parked, ready;
    private long readyBy;
    private MonitorOpen reverseOpen;
    private long reverseBy;
    private bool reverseCommitted, reverseMayOpen = true;

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length > 1) return 2;
        string option = args.Length == 1 ? args[0] : "";
        bool startMonitor = option == "--monitor-tray";
        bool background = option == "--tray" || startMonitor;
        var reverseClaim = Regex.Match(option, @"\A--monitor-open=([1-9][0-9]{0,9}):([1-9][0-9]{0,15}):([a-f0-9]{32}):(workbench|notifications)\z");
        bool reverse = reverseClaim.Success;
        bool monitorMode = option == "--monitor" || startMonitor || reverse;
        if (args.Length != 0 && !background && !monitorMode) return 2;
        var exe = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "DevHub.exe"));
        if (!File.Exists(exe)) return 2;
        var profile = Environment.GetEnvironmentVariable("DEVHUB_USER_DATA_DIR");
        if (String.IsNullOrWhiteSpace(profile)) profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "DevHub");
        string scope;
        using (var digest = SHA256.Create())
            scope = @"Local\DevHub.Resident.Profile." + Convert.ToBase64String(digest.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(profile.Trim()).ToUpperInvariant()))).Replace('/', '_');
        using (var predecessor = reverse ? MonitorOpen.Bind(reverseClaim, exe) : null)
        using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, scope + ".open"))
        using (var mutex = new Mutex(false, scope))
        {
            if (reverse && predecessor == null) return 2;
            bool held;
            // The monitor may handle a click immediately after signalling its own ready, before the old helper releases this mutex.
            try { held = mutex.WaitOne(reverse ? 2000 : 0); }
            catch (AbandonedMutexException) { held = true; }
            if (!background && !reverse) activate.Set();
            if (!held) return reverse ? 2 : 0;
            try
            {
                if (predecessor != null && predecessor.Cancel.WaitOne(0) && predecessor.ReadExit() == PredecessorExit.Live) return 0;
                using (var icon = Icon.ExtractAssociatedIcon(exe))
                using (var tray = new ResidentTray(exe, activate, icon ?? SystemIcons.Application, monitorMode, predecessor))
                {
                    if (!tray.Register()) return 3;
                    if (predecessor != null && !tray.PrepareReverse()) return 0;
                    if (startMonitor) tray.StartChild(true);
                    tray.timer.Start();
                    Application.Run();
                }
                return 0;
            }
            finally { mutex.ReleaseMutex(); }
        }
    }

    private ResidentTray(string executable, EventWaitHandle activate, Icon icon, bool monitorMode, MonitorOpen reverseOpen)
    {
        this.executable = executable;
        this.activate = activate;
        this.icon = icon;
        this.monitorMode = monitorMode;
        this.reverseOpen = reverseOpen;
        CreateHandle(new CreateParams { Caption = "DevHub native resident" });
        timer.Tick += Tick;
    }

    private bool Register()
    {
        data = new TrayData {
            Size = (uint)Marshal.SizeOf(typeof(TrayData)), Window = Handle, Id = IconId,
            Flags = 1 | 2 | 4, Callback = Callback, Icon = icon.Handle,
            Tip = "DevHub · 原生托盘", Info = "", InfoTitle = ""
        };
        registered = Shell_NotifyIcon(0, ref data);
        return registered;
    }

    private void Tick(object sender, EventArgs e)
    {
        // TrackPopupMenu pumps messages. Finish forwarding its choice before retiring this icon.
        if (choosingMenu) return;
        if (reverseOpen != null)
        {
            if (!registered && clock.ElapsedMilliseconds >= nextSample)
            {
                Register();
                nextSample = clock.ElapsedMilliseconds + 2000;
            }
            PollReverse();
            return;
        }
        if (ExitAfterChild()) return;
        if (child != null && monitorChild)
        {
            if (!monitorTimedOut && ready.WaitOne(0))
            {
                // The monitor owns its own tray and already holds these events after this helper retires.
                if (activate.WaitOne(0)) show.Set();
                if (child.HasExited) ExitAfterChild();
                else Application.ExitThread();
                return;
            }
            if (!monitorTimedOut && clock.ElapsedMilliseconds >= readyBy)
            {
                monitorTimedOut = true;
                quit.Set();
                ShowFailure("DevHub · 后台未就绪，等待退出");
            }
        }
        else if (child != null && clock.ElapsedMilliseconds >= readyBy && !ready.WaitOne(0))
        {
            // The child still owns its normal Electron entry if it could not bind the tray.
            Application.ExitThread();
            return;
        }
        if (activate.WaitOne(0)) OpenWorkbench();
        if (clock.ElapsedMilliseconds < nextSample) return;
        nextSample = clock.ElapsedMilliseconds + 2000;
        if (!registered && !Register()) return;
        if (child == null)
        {
            var processes = Process.GetProcesses();
            int count = processes.Length;
            foreach (var process in processes) process.Dispose();
            data.Tip = "DevHub · 原生驻留 · " + count.ToString(CultureInfo.InvariantCulture) + " 个进程";
        }
        else data.Tip = monitorChild ? (monitorTimedOut ? "DevHub · 后台未就绪，等待退出" : "DevHub · 正在启动后台监测") : "DevHub · 工作台已启动";
        registered = Shell_NotifyIcon(1, ref data);
    }

    private void OpenWorkbench()
    {
        if (reverseOpen != null || ExitAfterChild()) return;
        if (child != null)
        {
            if (!monitorTimedOut && !monitorCloseRequested)
            {
                AllowSetForegroundWindow((uint)child.Id);
                show.Set();
            }
            return;
        }
        StartChild(false);
    }

    private bool StartChild(bool monitor, bool notifications = false)
    {
        if (child != null) return false;
        try
        {
            var key = Guid.NewGuid().ToString("N");
            string prefix = @"Local\DevHub.Resident." + key;
            show = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + ".show");
            quit = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + ".quit");
            parked = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + ".park");
            ready = new EventWaitHandle(false, EventResetMode.ManualReset, prefix + ".ready");
            var start = new ProcessStartInfo(executable) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(executable) };
            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            start.EnvironmentVariables.Remove("DEVHUB_NATIVE_MONITOR_MODE");
            if (monitor) start.Arguments = "--devhub-resident-monitor";
            else
            {
                if (monitorMode) start.EnvironmentVariables["DEVHUB_NATIVE_MONITOR_MODE"] = "1";
                if (notifications) start.Arguments = "--devhub-open-notifications";
            }
            using (var self = Process.GetCurrentProcess())
                start.EnvironmentVariables["DEVHUB_NATIVE_RESIDENT"] = String.Format(CultureInfo.InvariantCulture, "{0}:{1}:{2}:{3}",
                    self.Id, (self.StartTime.ToFileTimeUtc() - UnixEpochFileTime) / 10000, Handle.ToInt64(), key);
            child = Process.Start(start);
            if (child == null) throw new InvalidOperationException("child-not-started");
        }
        catch (Exception)
        {
            CloseChildHandles();
            ShowFailure(monitor ? "DevHub · 后台未启动，双击恢复" : "DevHub · 无法打开工作台");
            return false;
        }
        monitorChild = monitor;
        readyBy = clock.ElapsedMilliseconds + ReadyTimeout;
        if (!monitor) AllowSetForegroundWindow((uint)child.Id);
        return true;
    }

    private bool ExitAfterChild()
    {
        if (child == null || !child.HasExited) return false;
        int exit = child.ExitCode;
        if (monitorChild)
        {
            bool close = exit == 4 || monitorCloseRequested;
            CloseChildHandles();
            if (close) Application.ExitThread();
            else ShowFailure("DevHub · 后台未启动，双击恢复");
            return close;
        }

        bool returnedToTray = parked.WaitOne(0);
        bool keep = returnedToTray ? !quit.WaitOne(0) : exit != 0;
        // An open request during park may outlive the old workbench's event poll.
        bool pendingOpen = keep && returnedToTray && show.WaitOne(0);
        CloseChildHandles();
        if (monitorMode && keep && returnedToTray && exit == 0)
        {
            if (StartChild(true) && pendingOpen) show.Set();
            return false;
        }
        if (pendingOpen) activate.Set();
        if (!keep) Application.ExitThread();
        return !keep;
    }

    private void CloseChildHandles()
    {
        if (child != null) child.Dispose();
        child = null;
        monitorChild = monitorTimedOut = monitorCloseRequested = false;
        foreach (var signal in new[] { show, quit, parked, ready }) if (signal != null) signal.Dispose();
        show = quit = parked = ready = null;
    }

    private void ShowFailure(string tip)
    {
        data.Tip = tip;
        if (monitorMode) registered = Shell_NotifyIcon(1, ref data);
        else Shell_NotifyIcon(1, ref data);
        nextSample = clock.ElapsedMilliseconds + 5000;
    }

    private bool PrepareReverse()
    {
        reverseBy = clock.ElapsedMilliseconds + ReadyTimeout;
        if (reverseOpen.ReadExit() != PredecessorExit.Live)
        {
            reverseMayOpen = false;
            ShowFailure("DevHub · 后台退出未确认，等待恢复");
            return true;
        }
        return !reverseOpen.Cancel.WaitOne(0) && reverseOpen.Ready.Set();
    }

    private void PollReverse()
    {
        var state = reverseOpen.ReadExit();
        bool cancelled = reverseOpen.Cancel.WaitOne(0);
        long now = clock.ElapsedMilliseconds;
        if (!reverseCommitted && reverseMayOpen && !cancelled && now < reverseBy && reverseOpen.Commit.WaitOne(0))
        {
            reverseCommitted = true;
            reverseBy = now + ReadyTimeout;
        }
        if (state == PredecessorExit.Live)
        {
            if (!reverseCommitted && (cancelled || now >= reverseBy)) Application.ExitThread();
            else if (cancelled || now >= reverseBy) KeepReverseRecovery();
            return;
        }
        if (state == PredecessorExit.Unknown)
        {
            KeepReverseRecovery();
            return;
        }
        bool open = state == PredecessorExit.Clean && reverseMayOpen && reverseCommitted && !cancelled && now < reverseBy;
        bool notifications = reverseOpen.Notifications;
        reverseOpen.Dispose();
        reverseOpen = null;
        if (open) StartChild(false, notifications);
        else
        {
            activate.WaitOne(0);
            ShowFailure("DevHub · 后台退出未确认，双击恢复");
        }
    }

    private void KeepReverseRecovery()
    {
        if (!reverseMayOpen) return;
        reverseMayOpen = false;
        ShowFailure("DevHub · 后台退出未确认，等待恢复");
    }

    protected override void WndProc(ref Message message)
    {
        if (taskbarCreated != 0 && message.Msg == taskbarCreated) { Register(); return; }
        if (message.Msg == Callback && message.WParam == new IntPtr(IconId))
        {
            if (message.LParam == new IntPtr(LeftDoubleClick)) { OpenWorkbench(); return; }
            if (message.LParam == new IntPtr(RightUp)) { ShowMenu(); return; }
        }
        base.WndProc(ref message);
    }

    private void ShowMenu()
    {
        if (choosingMenu) return;
        var menu = CreatePopupMenu();
        if (menu == IntPtr.Zero) return;
        choosingMenu = monitorMode;
        try
        {
            AppendMenu(menu, 0, new UIntPtr(1), "打开 DevHub");
            AppendMenu(menu, 0, new UIntPtr(2), "退出 DevHub");
            var point = Cursor.Position;
            SetForegroundWindow(Handle);
            uint choice = TrackPopupMenu(menu, 0x100 | 0x2, point.X, point.Y, 0, Handle, IntPtr.Zero);
            PostMessage(Handle, 0, IntPtr.Zero, IntPtr.Zero);
            if (choice == 1) OpenWorkbench();
            if (choice == 2 && reverseOpen != null)
            {
                reverseOpen.Cancel.Set();
                Application.ExitThread();
            }
            else if (choice == 2 && !ExitAfterChild())
            {
                if (child == null) Application.ExitThread();
                else
                {
                    if (monitorChild) monitorCloseRequested = true;
                    quit.Set();
                }
            }
        }
        finally
        {
            choosingMenu = false;
            DestroyMenu(menu);
        }
    }

    public void Dispose()
    {
        timer.Stop();
        timer.Dispose();
        CloseChildHandles();
        if (Handle != IntPtr.Zero)
        {
            Shell_NotifyIcon(2, ref data);
            DestroyHandle();
        }
    }

    private enum PredecessorExit { Live, Clean, Failed, Unknown }

    private sealed class MonitorOpen : IDisposable
    {
        private const uint Synchronize = 0x00100000, QueryLimitedInformation = 0x1000, WaitTimeout = 0x102;
        private readonly SafeProcessHandle process;
        public readonly EventWaitHandle Ready, Commit, Cancel;
        public readonly bool Notifications;

        private MonitorOpen(SafeProcessHandle process, EventWaitHandle ready, EventWaitHandle commit, EventWaitHandle cancel, bool notifications)
        {
            this.process = process;
            Ready = ready;
            Commit = commit;
            Cancel = cancel;
            Notifications = notifications;
        }

        public static MonitorOpen Bind(Match claim, string executable)
        {
            uint pid;
            long startedAt;
            if (!UInt32.TryParse(claim.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out pid) ||
                !Int64.TryParse(claim.Groups[2].Value, NumberStyles.None, CultureInfo.InvariantCulture, out startedAt)) return null;

            SafeProcessHandle process = null;
            EventWaitHandle ready = null, commit = null, cancel = null;
            bool bound = false;
            try
            {
                // One handle must establish the identity and observe the exit; never look up this PID again.
                process = OpenProcess(Synchronize | QueryLimitedInformation, false, pid);
                if (process.IsInvalid || WaitForSingleObject(process, 0) != WaitTimeout) return null;
                long created, exited, kernel, user;
                if (!GetProcessTimes(process, out created, out exited, out kernel, out user) ||
                    (created - UnixEpochFileTime) / 10000 != startedAt) return null;
                var image = new StringBuilder(32768);
                uint length = (uint)image.Capacity;
                if (!QueryFullProcessImageName(process, 0, image, ref length) ||
                    !String.Equals(Path.GetFullPath(image.ToString()), executable, StringComparison.OrdinalIgnoreCase)) return null;

                string prefix = @"Local\DevHub.Resident.Open." + claim.Groups[3].Value;
                ready = EventWaitHandle.OpenExisting(prefix + ".ready", EventWaitHandleRights.Modify);
                commit = EventWaitHandle.OpenExisting(prefix + ".commit", EventWaitHandleRights.Synchronize);
                cancel = EventWaitHandle.OpenExisting(prefix + ".cancel", EventWaitHandleRights.Synchronize | EventWaitHandleRights.Modify);
                if (WaitForSingleObject(process, 0) != WaitTimeout) return null;
                var request = new MonitorOpen(process, ready, commit, cancel, claim.Groups[4].Value == "notifications");
                bound = true;
                return request;
            }
            catch (Exception)
            {
                return null;
            }
            finally
            {
                if (!bound)
                {
                    if (cancel != null) cancel.Dispose();
                    if (commit != null) commit.Dispose();
                    if (ready != null) ready.Dispose();
                    if (process != null) process.Dispose();
                }
            }
        }

        public PredecessorExit ReadExit()
        {
            uint state = WaitForSingleObject(process, 0);
            if (state == WaitTimeout) return PredecessorExit.Live;
            if (state != 0) return PredecessorExit.Unknown;
            uint exit;
            return GetExitCodeProcess(process, out exit) && exit == 0 ? PredecessorExit.Clean : PredecessorExit.Failed;
        }

        public void Dispose()
        {
            if (process.IsClosed) return;
            Cancel.Dispose();
            Commit.Dispose();
            Ready.Dispose();
            process.Dispose();
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TrayData
    {
        public uint Size;
        public IntPtr Window;
        public uint Id, Flags, Callback;
        public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string InfoTitle;
        public uint InfoFlags;
        public Guid ItemGuid;
        public IntPtr BalloonIcon;
    }

    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool Shell_NotifyIcon(uint command, ref TrayData data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterWindowMessage(string message);
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(uint processId);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool AppendMenu(IntPtr menu, uint flags, UIntPtr item, string label);
    [DllImport("user32.dll")] private static extern uint TrackPopupMenu(IntPtr menu, uint flags, int x, int y, int reserved, IntPtr window, IntPtr rect);
    [DllImport("user32.dll")] private static extern bool DestroyMenu(IntPtr menu);
    [DllImport("kernel32.dll")] private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(SafeProcessHandle handle, uint milliseconds);
    [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(SafeProcessHandle process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(SafeProcessHandle process, out uint exitCode);
    [DllImport("kernel32.dll", EntryPoint = "QueryFullProcessImageNameW", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool QueryFullProcessImageName(SafeProcessHandle process, uint flags, StringBuilder path, ref uint size);
}
