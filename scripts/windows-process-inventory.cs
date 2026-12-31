using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class WindowsProcessInventory
{
    private const string Columns = "ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime,ThreadCount,HandleCount,Priority,CreationDate";
    private const long UnixEpochFileTime = 116444736000000000L;
    private const long MaxUnixStartMs = 253402300799999L;
    private const int MaxConsoleLines = 500;
    private const int MaxConsoleChars = 20000;
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const uint Synchronize = 0x00100000;
    private const uint WaitTimeout = 258;
    private const uint GenericRead = 0x80000000;
    private const uint FileShareReadWrite = 3;
    private const uint OpenExisting = 3;
    private const int DeepDetailAccess = 20;
    private const int DeepDetailFieldUnavailable = 21;
    private const int DeepDetailUnsupported = 22;
    private const int DeepDetailIdentityUnavailable = 23;
    private const int DeepDetailStale = 31;

    private static string CsvCell(object value, string field)
    {
        if (value == null) return "\"\"";
        string text = Convert.ToString(value, CultureInfo.InvariantCulture);
        if (field == "CreationDate" && !String.IsNullOrEmpty(text))
            text = ManagementDateTimeConverter.ToDateTime(text).ToUniversalTime().ToString("o", CultureInfo.InvariantCulture);
        return "\"" + text.Replace("\"", "\"\"") + "\"";
    }

    private static void WriteInventory()
    {
        // Keep CIM query, projection and unknown fields unchanged.
        var columns = Columns.Split(',');
        var query = new ObjectQuery("SELECT " + Columns + " FROM Win32_Process");
        var options = new EnumerationOptions { Rewindable = false, ReturnImmediately = true, Timeout = TimeSpan.FromSeconds(3) };
        using (var searcher = new ManagementObjectSearcher(new ManagementScope(@"\\.\root\cimv2"), query, options))
        using (var rows = searcher.Get())
        {
            Console.WriteLine("\"" + Columns.Replace(",", "\",\"") + "\"");
            var cells = new string[columns.Length];
            foreach (ManagementObject row in rows)
            using (row)
            {
                for (int i = 0; i < cells.Length; i++) cells[i] = CsvCell(row[columns[i]], columns[i]);
                Console.WriteLine(String.Join(",", cells));
            }
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length != 0 && args[0] == "--process-deep-detail") return ReadProcessDeepDetail(args);
            if (args.Length != 0) return ReadConsole(args);
            WriteInventory();
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name);
            return 1;
        }
    }

    private static int ReadProcessDeepDetail(string[] args)
    {
        int pid;
        long startedAt;
        if (args.Length != 3 || !TryPositiveInt(args[1], Int32.MaxValue, out pid) ||
            !Int64.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out startedAt) ||
            startedAt <= 0 || startedAt > MaxUnixStartMs)
            return DeepDetailFailure(2, "E_DEEP_DETAIL_ARGUMENTS");

        using (var process = OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, (uint)pid))
        {
            if (process.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 5) return DeepDetailFailure(DeepDetailAccess, "E_TARGET_ACCESS");
                return DeepDetailIdentityFailure(error == 87 ? "E_TARGET_DEAD" : "E_TARGET_IDENTITY", 0);
            }
            long created;
            string reason = CheckGeneration(process, startedAt, out created);
            if (reason != null) return DeepDetailIdentityFailure(reason, created);

            Dictionary<string, object> result = null;
            long? cimStartedAt = null;
            int unavailable = DeepDetailFieldUnavailable;
            try
            {
                string instance = "Win32_Process.Handle=\"" + pid.ToString(CultureInfo.InvariantCulture) + "\"";
                using (var row = new ManagementObject(new ManagementScope(@"\\.\root\cimv2"), new ManagementPath(instance), null))
                {
                    row.Get();
                    cimStartedAt = ParseCimStartedAt(row["CreationDate"] as string);
                    if (cimStartedAt == startedAt)
                    {
                        using (var owner = row.InvokeMethod("GetOwner", null, null))
                        {
                            object status = owner == null ? null : owner["ReturnValue"];
                            if (Equals(status, 2u) || Equals(status, 3u)) unavailable = DeepDetailAccess;
                            else if (Equals(status, 0u)) result = ReadProcessDeepFields(pid, created, cimStartedAt.Value, row, owner["User"] as string);
                        }
                    }
                }
            }
            catch (UnauthorizedAccessException) { unavailable = DeepDetailAccess; }
            catch (ManagementException error)
            {
                if (error.ErrorCode == ManagementStatus.AccessDenied) unavailable = DeepDetailAccess;
                else if (error.ErrorCode == ManagementStatus.NotSupported || error.ErrorCode == ManagementStatus.InvalidNamespace ||
                         error.ErrorCode == ManagementStatus.InvalidClass || error.ErrorCode == ManagementStatus.InvalidMethod)
                    unavailable = DeepDetailUnsupported;
                else if (error.ErrorCode != ManagementStatus.NotFound) throw;
            }
            catch (Win32Exception error)
            {
                if (error.NativeErrorCode == 5) unavailable = DeepDetailAccess;
                else if (error.NativeErrorCode != 87) throw;
            }
            catch (InvalidOperationException) { } // Process metrics can disappear before the held handle signals exit.
            catch (ArgumentException) { } // Process.GetProcessById can lose the race with exit.

            reason = CheckGeneration(process, startedAt, out created);
            if (reason != null) return DeepDetailIdentityFailure(reason, created);
            if (cimStartedAt.HasValue && cimStartedAt.Value != startedAt)
                return DeepDetailFailure(DeepDetailStale, "E_TARGET_GENERATION actual=" + cimStartedAt.Value.ToString(CultureInfo.InvariantCulture));
            if (result == null)
                return DeepDetailFailure(unavailable, unavailable == DeepDetailAccess ? "E_TARGET_ACCESS" :
                    unavailable == DeepDetailUnsupported ? "E_DEEP_DETAIL_UNSUPPORTED" : "E_DEEP_DETAIL_FIELD_UNAVAILABLE");

            Console.WriteLine(new JavaScriptSerializer().Serialize(result));
            return 0;
        }
    }

    private static long? ParseCimStartedAt(string value)
    {
        // Keep the DMTF microseconds and minute offset until the exact Unix millisecond comparison.
        DateTime clock;
        int utcOffsetMinutes;
        if (value == null || value.Length != 25 || (value[21] != '+' && value[21] != '-') ||
            !DateTime.TryParseExact(value.Substring(0, 21), "yyyyMMddHHmmss.ffffff", CultureInfo.InvariantCulture, DateTimeStyles.None, out clock) ||
            !Int32.TryParse(value.Substring(21), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out utcOffsetMinutes))
            return null;
        long ticks = clock.Ticks - utcOffsetMinutes * TimeSpan.TicksPerMinute - new DateTime(1970, 1, 1).Ticks;
        return ticks >= TimeSpan.TicksPerMillisecond ? (long?)(ticks / TimeSpan.TicksPerMillisecond) : null;
    }

    private static Dictionary<string, object> ReadProcessDeepFields(int pid, long created, long cimStartedAt, ManagementObject row, string userName)
    {
        string name = row["Name"] as string;
        string executablePath = row["ExecutablePath"] as string;
        string commandLine = row["CommandLine"] as string;
        var ioReadBytes = row["ReadTransferCount"] as ulong?;
        var ioWriteBytes = row["WriteTransferCount"] as ulong?;
        if (String.IsNullOrWhiteSpace(userName) || String.IsNullOrWhiteSpace(name) ||
            String.IsNullOrWhiteSpace(commandLine) || !ioReadBytes.HasValue || !ioWriteBytes.HasValue)
            return null;

        using (var metrics = Process.GetProcessById(pid))
        {
            try
            {
                var mainModule = metrics.MainModule;
                if (mainModule != null && !String.IsNullOrWhiteSpace(mainModule.FileName)) executablePath = mainModule.FileName;
            }
            catch (Win32Exception) { } // The current query also uses CIM when Process.Path is unreadable.

            int threadCount = metrics.Threads.Count, handleCount = metrics.HandleCount;
            long memoryRSS = metrics.WorkingSet64, memoryVMS = metrics.VirtualMemorySize64;
            if (String.IsNullOrWhiteSpace(executablePath) || threadCount <= 0 || handleCount < 0 || memoryRSS <= 0 || memoryVMS <= 0)
                return null;

            return new Dictionary<string, object> {
                { "pid", pid }, { "name", name }, { "executablePath", executablePath }, { "commandLine", commandLine },
                { "startTime", DateTime.FromFileTimeUtc(created).ToString("o", CultureInfo.InvariantCulture) },
                { "processStartedAt", (created - UnixEpochFileTime) / TimeSpan.TicksPerMillisecond },
                { "cimProcessStartedAt", cimStartedAt }, { "userName", userName },
                { "services", new object[0] }, { "requiresElevation", false },
                { "threadCount", threadCount }, { "handleCount", handleCount }, { "memoryRSS", memoryRSS }, { "memoryVMS", memoryVMS },
                { "ioReadBytes", ioReadBytes.Value }, { "ioWriteBytes", ioWriteBytes.Value }
            };
        }
    }

    private static int DeepDetailIdentityFailure(string reason, long created)
    {
        if (reason == "E_TARGET_DEAD") return DeepDetailFailure(DeepDetailStale, reason);
        if (reason == "E_TARGET_GENERATION")
        {
            if (created >= UnixEpochFileTime)
                reason += " actual=" + ((created - UnixEpochFileTime) / TimeSpan.TicksPerMillisecond).ToString(CultureInfo.InvariantCulture);
            return DeepDetailFailure(DeepDetailStale, reason);
        }
        return DeepDetailFailure(DeepDetailIdentityUnavailable, reason);
    }

    private static int DeepDetailFailure(int exitCode, string reason)
    {
        Console.Error.WriteLine(reason);
        return exitCode;
    }

    private static int ReadConsole(string[] args)
    {
        bool titleOnly = args[0] == "--console-read-title";
        bool tail = args[0] == "--console-read-tail";
        int pid, lines = 0, maxChars = 0;
        long startedAt;
        if ((!titleOnly && !tail) || args.Length != (titleOnly ? 3 : 5) ||
            !TryPositiveInt(args[1], Int32.MaxValue, out pid) ||
            !Int64.TryParse(args[2], NumberStyles.None, CultureInfo.InvariantCulture, out startedAt) ||
            startedAt <= 0 || startedAt > MaxUnixStartMs ||
            (tail && (!TryPositiveInt(args[3], MaxConsoleLines, out lines) ||
                      !TryPositiveInt(args[4], MaxConsoleChars, out maxChars))))
        {
            Console.Error.WriteLine("E_RESIDENT_CONSOLE_ARGUMENTS");
            return 2;
        }

        // Keep the original stdout pipe separate from the console that is temporarily attached.
        var output = Console.Out;
        output.WriteLine(ReadTargetConsole(pid, startedAt, tail, lines, maxChars));
        return 0;
    }

    private static bool TryPositiveInt(string value, int max, out int parsed)
    {
        return Int32.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out parsed) && parsed > 0 && parsed <= max;
    }

    private static string ReadTargetConsole(int pid, long startedAt, bool tail, int lines, int maxChars)
    {
        using (var process = OpenProcess(ProcessQueryLimitedInformation | Synchronize, false, (uint)pid))
        {
            if (process.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 5) return FailedRead(pid, tail, false, "E_TARGET_ACCESS");
                return FailedRead(pid, tail, false, error == 87 ? "E_TARGET_DEAD" : "E_TARGET_IDENTITY");
            }
            string reason = CheckGeneration(process, startedAt);
            if (reason != null) return FailedRead(pid, tail, false, reason);
            FreeConsole();
            if (!AttachConsole((uint)pid)) return FailedRead(pid, tail, false, "E_ATTACH_FAILED");
            try
            {
                var titleBuffer = new char[1024];
                int titleLength = GetConsoleTitleW(titleBuffer, titleBuffer.Length);
                string title = titleLength > 0 ? new string(titleBuffer, 0, Math.Min(titleLength, titleBuffer.Length)) : null;
                string result;
                if (tail) result = ReadTail(pid, title, lines, maxChars);
                else if (title != null) result = BeginResult(pid, true, true) + ",\"title\":" + JsonString(title) + "}";
                else result = FailedRead(pid, false, true, "E_TITLE_EMPTY");
                reason = CheckGeneration(process, startedAt);
                return reason == null ? result : FailedRead(pid, tail, true, reason);
            }
            finally { FreeConsole(); }
        }
    }

    private static string CheckGeneration(SafeProcessHandle process, long startedAt)
    {
        long created;
        return CheckGeneration(process, startedAt, out created);
    }

    private static string CheckGeneration(SafeProcessHandle process, long startedAt, out long created)
    {
        long exited, kernel, user;
        if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) return "E_TARGET_IDENTITY";
        uint state = WaitForSingleObject(process, 0);
        if (state == 0) return "E_TARGET_DEAD";
        if (state != WaitTimeout) return "E_TARGET_IDENTITY";
        // The scanner's UTC timestamp is parsed to integer Unix milliseconds.
        return created >= UnixEpochFileTime && (created - UnixEpochFileTime) / 10000 == startedAt
            ? null : "E_TARGET_GENERATION";
    }

    private static string ReadTail(int pid, string title, int lines, int maxChars)
    {
        using (var output = CreateFileW("CONOUT$", GenericRead, FileShareReadWrite, IntPtr.Zero, OpenExisting, 0, IntPtr.Zero))
        {
            if (output.IsInvalid) return FailedRead(pid, true, true, "E_CONOUT_OPEN");
            ScreenBufferInfo info;
            if (!GetConsoleScreenBufferInfo(output, out info) || info.Size.X <= 0 || info.Size.Y <= 0)
                return FailedRead(pid, true, true, "E_SCREEN_BUFFER_INFO");

            // Keep scrollback above the active UI, not the unfilled allocation below it.
            int cursorY = info.CursorPosition.Y;
            int activeEnd = cursorY >= info.Top && cursorY <= info.Bottom ? info.Bottom : cursorY;
            int lastRow = Math.Min(info.Size.Y - 1, Math.Max(0, activeEnd));
            int lineCount = Math.Min(lines, lastRow + 1);
            int firstRow = lastRow + 1 - lineCount;
            var row = new char[info.Size.X];
            var text = new StringBuilder(maxChars);
            int pendingNewlines = 0;
            for (int y = firstRow; y <= lastRow; y++)
            {
                int count;
                // A successful Win32 read can return fewer UTF-16 characters than buffer columns.
                if (!ReadConsoleOutputCharacterW(output, row, row.Length, new Coord { X = 0, Y = (short)y }, out count) || count < 0 || count > row.Length)
                    return FailedRead(pid, true, true, "E_SCREEN_BUFFER_READ");
                while (count > 0 && IsRowWhitespace(row[count - 1])) count--;
                if (y > firstRow) pendingNewlines++;
                if (count == 0) continue;

                int chars = Math.Min(count, maxChars);
                int newlines = Math.Min(pendingNewlines, maxChars - chars);
                int overflow = text.Length + newlines + chars - maxChars;
                if (overflow > 0) text.Remove(0, overflow);
                text.Append('\n', newlines).Append(row, count - chars, chars);
                pendingNewlines = 0;
            }

            return BeginResult(pid, true, true) + ",\"text\":" + JsonString(text.ToString()) +
                ",\"lineCount\":" + lineCount.ToString(CultureInfo.InvariantCulture) +
                (title == null ? "" : ",\"title\":" + JsonString(title)) + "}";
        }
    }

    private static bool IsRowWhitespace(char ch)
    {
        // Match the workbench's JavaScript /\s/ trimming, including the BOM and excluding NEL.
        return (ch >= '\t' && ch <= '\r') || ch == ' ' || ch == '\u00a0' || ch == '\u1680' ||
            (ch >= '\u2000' && ch <= '\u200a') || ch == '\u2028' || ch == '\u2029' ||
            ch == '\u202f' || ch == '\u205f' || ch == '\u3000' || ch == '\ufeff';
    }

    private static string BeginResult(int pid, bool ok, bool attached)
    {
        return "{\"ok\":" + (ok ? "true" : "false") + ",\"pid\":" + pid.ToString(CultureInfo.InvariantCulture) +
            ",\"attached\":" + (attached ? "true" : "false");
    }

    private static string FailedRead(int pid, bool tail, bool attached, string reason)
    {
        return BeginResult(pid, false, attached) + ",\"error\":" + JsonString(reason) +
            (tail ? ",\"degradedTo\":\"title-only\"" : "") + "}";
    }

    private static string JsonString(string value)
    {
        var json = new StringBuilder(value.Length + 2).Append('"');
        foreach (char ch in value)
        {
            if (ch == '"' || ch == '\\') json.Append('\\').Append(ch);
            else if (ch < ' ' || Char.IsSurrogate(ch)) json.Append("\\u").Append(((int)ch).ToString("x4", CultureInfo.InvariantCulture));
            else json.Append(ch);
        }
        return json.Append('"').ToString();
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Coord { public short X, Y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct ScreenBufferInfo
    {
        public Coord Size, CursorPosition;
        public ushort Attributes;
        public short Left, Top, Right, Bottom;
        public Coord MaximumWindowSize;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(SafeProcessHandle process, uint milliseconds);
    [DllImport("kernel32.dll")]
    private static extern bool GetProcessTimes(SafeProcessHandle process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")]
    private static extern bool AttachConsole(uint processId);
    [DllImport("kernel32.dll")]
    private static extern bool FreeConsole();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint sharing, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetConsoleTitleW([Out] char[] title, int length);
    [DllImport("kernel32.dll")]
    private static extern bool GetConsoleScreenBufferInfo(SafeFileHandle output, out ScreenBufferInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool ReadConsoleOutputCharacterW(SafeFileHandle output, [Out] char[] chars, int length, Coord start, out int count);
}
