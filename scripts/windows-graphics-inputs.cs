using System;
using System.Globalization;
using System.IO;
using System.Management;
using System.Security;
using System.Text;
using Microsoft.Win32;

internal static class WindowsGraphicsInputs
{
    private const string Fields = "Name,AdapterCompatibility,PNPDeviceID,AdapterRAM,VideoMemoryType,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentBitsPerPixel,CurrentRefreshRate";
    private const string DriverClass = @"SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    private const int MaxOutputBytes = 64 * 1024;

    private static int Main()
    {
        string stage = "video-controller";
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            var text = new StringBuilder();
            text.AppendLine("--DEVHUB-GRAPHICS-INPUTS-V1--");
            var fields = Fields.Split(',');
            var options = new EnumerationOptions { Rewindable = false, ReturnImmediately = true, Timeout = TimeSpan.FromSeconds(3) };
            var query = new ObjectQuery("SELECT " + Fields + " FROM Win32_VideoController");
            using (var search = new ManagementObjectSearcher(new ManagementScope(@"\\.\root\cimv2"), query, options))
            using (var rows = search.Get())
            {
                int count = 0;
                foreach (ManagementObject row in rows)
                using (row)
                {
                    if (++count > 64) throw new InvalidOperationException();
                    foreach (var key in fields)
                        text.Append(key).Append(" : ").AppendLine(Value(row[key]));
                    text.AppendLine();
                    if (text.Length > MaxOutputBytes) throw new InvalidOperationException();
                }
            }
            text.AppendLine("--DEVHUB-DRIVER-CAPACITY--");
            stage = "driver-keys";
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var drivers = machine.OpenSubKey(DriverClass, false))
            {
                if (drivers != null)
                {
                    var names = drivers.GetSubKeyNames();
                    if (names.Length > 128) throw new InvalidOperationException();
                    foreach (var name in names)
                    {
                        try
                        {
                            using (var driver = drivers.OpenSubKey(name, false))
                            {
                                if (driver == null) continue;
                                var id = driver.GetValue("MatchingDeviceId") as string;
                                var bytes = driver.GetValue("HardwareInformation.qwMemorySize");
                                if (String.IsNullOrEmpty(id) || !(bytes is long)) continue;
                                text.Append("MatchingDeviceId : ").AppendLine(Value(id));
                                text.Append("HardwareInformation.qwMemorySize : ").AppendLine(Value(bytes));
                                text.AppendLine();
                                if (text.Length > MaxOutputBytes) throw new InvalidOperationException();
                            }
                        }
                        // The original registry pipeline uses -ErrorAction SilentlyContinue per key.
                        catch (SecurityException) { }
                        catch (UnauthorizedAccessException) { }
                        catch (IOException) { }
                    }
                }
            }
            text.AppendLine("--DEVHUB-GRAPHICS-END--");
            string output = text.ToString();
            if (Encoding.UTF8.GetByteCount(output) > MaxOutputBytes) throw new InvalidOperationException();
            Console.Write(output);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(stage + ":" + error.GetType().Name);
            return 1;
        }
    }

    private static string Value(object value)
    {
        return Convert.ToString(value, CultureInfo.InvariantCulture).Replace('\r', ' ').Replace('\n', ' ');
    }
}
