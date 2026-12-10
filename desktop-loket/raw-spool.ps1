$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct MentariDocInfo {
  [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
  [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
  [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
}
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct MentariPrinterDefaults {
  [MarshalAs(UnmanagedType.LPWStr)] public string pDatatype;
  public IntPtr pDevMode;
  public int DesiredAccess;
}
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct MentariPrinterInfo5 {
  [MarshalAs(UnmanagedType.LPWStr)] public string pPrinterName;
  [MarshalAs(UnmanagedType.LPWStr)] public string pPortName;
  public uint Attributes;
  public uint DeviceNotSelectedTimeout;
  public uint TransmissionRetryTimeout;
}
public class MentariRawSend {
  const int EnumLocal = 2;
  const int EnumConnections = 4;
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern int StartDocPrinter(IntPtr handle, int level, IntPtr info);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);
  [DllImport("winspool.drv", EntryPoint = "EnumPrintersW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern bool EnumPrinters(int flags, string name, int level, IntPtr buffer, int size, out int needed, out int returned);
  [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteFile(IntPtr handle, byte[] data, int count, out int written, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern uint FormatMessage(uint flags, IntPtr source, uint code, uint language, StringBuilder buffer, uint size, IntPtr arguments);
  static string systemMessage(int code) {
    StringBuilder buffer = new StringBuilder(320);
    uint count = FormatMessage(0x1200, IntPtr.Zero, (uint)code, 0, buffer, (uint)buffer.Capacity, IntPtr.Zero);
    if (count == 0) return "";
    return buffer.ToString().Replace("\r", " ").Replace("\n", " ").Trim();
  }
  static string win32(int code) {
    string text = systemMessage(code);
    return text.Length == 0 ? code.ToString() : code + " " + text;
  }
  static string keyOf(string value) {
    if (string.IsNullOrEmpty(value)) return "";
    StringBuilder buffer = new StringBuilder(value.Length);
    foreach (char item in value) {
      if (char.IsLetterOrDigit(item)) buffer.Append(char.ToLowerInvariant(item));
    }
    return buffer.ToString();
  }
  static bool livePort(string port) {
    if (string.IsNullOrEmpty(port)) return false;
    string name = port.Trim().ToUpperInvariant();
    return name.StartsWith("USB") || name.StartsWith("DOT") || name.StartsWith("ESD") || name.StartsWith("LPT");
  }
  static void collect(string wanted, List<string> names, List<string> ports) {
    int needed;
    int returned;
    EnumPrinters(EnumLocal | EnumConnections, null, 5, IntPtr.Zero, 0, out needed, out returned);
    if (needed <= 0) return;
    IntPtr buffer = Marshal.AllocHGlobal(needed);
    try {
      if (!EnumPrinters(EnumLocal | EnumConnections, null, 5, buffer, needed, out needed, out returned)) return;
      int stride = Marshal.SizeOf(typeof(MentariPrinterInfo5));
      string wantKey = keyOf(wanted);
      var extraNames = new List<string>();
      var extraPorts = new List<string>();
      for (int index = 0; index < returned; index++) {
        IntPtr item = new IntPtr(buffer.ToInt64() + (long)index * stride);
        MentariPrinterInfo5 info = (MentariPrinterInfo5)Marshal.PtrToStructure(item, typeof(MentariPrinterInfo5));
        string printer = info.pPrinterName ?? "";
        string port = info.pPortName ?? "";
        if (printer.Length == 0) continue;
        bool exact = string.Equals(printer, wanted, StringComparison.OrdinalIgnoreCase);
        string itemKey = keyOf(printer);
        bool related = exact || (wantKey.Length > 0 && itemKey.Length > 0 && (itemKey == wantKey || itemKey.Contains(wantKey) || wantKey.Contains(itemKey)));
        if (!related) continue;
        bool usb = livePort(port) && !port.Trim().StartsWith("LPT", StringComparison.OrdinalIgnoreCase);
        if (exact && usb) {
          extraNames.Insert(0, printer);
          extraPorts.Insert(0, port);
        } else if (usb) {
          extraNames.Add(printer);
          extraPorts.Add(port);
        } else if (exact) {
          extraNames.Add(printer);
          extraPorts.Add(port);
        } else {
          extraNames.Add(printer);
          extraPorts.Add(port);
        }
      }
      var usbNames = new List<string>();
      var usbPorts = new List<string>();
      var otherNames = new List<string>();
      var otherPorts = new List<string>();
      for (int index = 0; index < extraNames.Count; index++) {
        bool usb = livePort(extraPorts[index]) && !extraPorts[index].Trim().StartsWith("LPT", StringComparison.OrdinalIgnoreCase);
        if (usb) {
          usbNames.Add(extraNames[index]);
          usbPorts.Add(extraPorts[index]);
        } else {
          otherNames.Add(extraNames[index]);
          otherPorts.Add(extraPorts[index]);
        }
      }
      names.AddRange(usbNames);
      ports.AddRange(usbPorts);
      names.AddRange(otherNames);
      ports.AddRange(otherPorts);
    } finally {
      Marshal.FreeHGlobal(buffer);
    }
  }
  static string tryOpen(string printer, bool rawDatatype, out IntPtr handle) {
    handle = IntPtr.Zero;
    if (!rawDatatype) {
      if (OpenPrinter(printer, out handle, IntPtr.Zero)) return null;
      int code = Marshal.GetLastWin32Error();
      handle = IntPtr.Zero;
      return win32(code);
    }
    MentariPrinterDefaults defaults = new MentariPrinterDefaults();
    defaults.pDatatype = "RAW";
    defaults.pDevMode = IntPtr.Zero;
    defaults.DesiredAccess = 0x8;
    int size = Marshal.SizeOf(typeof(MentariPrinterDefaults));
    IntPtr pointer = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(defaults, pointer, false);
      bool opened = OpenPrinter(printer, out handle, pointer);
      int code = Marshal.GetLastWin32Error();
      if (opened) return null;
      handle = IntPtr.Zero;
      return win32(code);
    } finally {
      Marshal.DestroyStructure(pointer, typeof(MentariPrinterDefaults));
      Marshal.FreeHGlobal(pointer);
    }
  }
  static string writePort(string port, byte[] data) {
    if (string.IsNullOrEmpty(port)) return "PORT 0 nama port kosong";
    string trimmed = port.Trim().TrimEnd(':');
    string path = trimmed.StartsWith("\\\\") ? trimmed : "\\\\.\\" + trimmed;
    IntPtr handle = CreateFile(path, 0x40000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (handle == new IntPtr(-1)) return "PORT " + win32(Marshal.GetLastWin32Error()) + " path=" + path;
    try {
      int written;
      bool ok = WriteFile(handle, data, data.Length, out written, IntPtr.Zero);
      if (!ok || written != data.Length) return "PORT " + win32(Marshal.GetLastWin32Error()) + " " + written + "/" + data.Length;
      return "OK PORT " + written;
    } finally {
      CloseHandle(handle);
    }
  }
  static int startRawDoc(IntPtr handle, out int error) {
    error = 0;
    IntPtr docName = Marshal.StringToHGlobalUni("Struk");
    IntPtr dataType = Marshal.StringToHGlobalUni("RAW");
    IntPtr info = Marshal.AllocHGlobal(IntPtr.Size * 3);
    try {
      Marshal.WriteIntPtr(info, 0, docName);
      Marshal.WriteIntPtr(info, IntPtr.Size, IntPtr.Zero);
      Marshal.WriteIntPtr(info, IntPtr.Size * 2, dataType);
      int job = StartDocPrinter(handle, 1, info);
      if (job == 0) error = Marshal.GetLastWin32Error();
      return job;
    } finally {
      Marshal.FreeHGlobal(docName);
      Marshal.FreeHGlobal(dataType);
      Marshal.FreeHGlobal(info);
    }
  }
  static IntPtr sessionHandle = IntPtr.Zero;
  static string sessionPrinter = "";
  static void releaseSession() {
    if (sessionHandle == IntPtr.Zero) return;
    ClosePrinter(sessionHandle);
    sessionHandle = IntPtr.Zero;
    sessionPrinter = "";
  }
  static string writeDoc(IntPtr handle, string exact, string port, byte[] data, out int startCode) {
    startCode = 0;
    int startError;
    int job = startRawDoc(handle, out startError);
    if (job == 0) {
      startCode = startError;
      return "START GetLastError " + win32(startCode) + " name=" + exact + " port=" + port + " datatype=RAW";
    }
    if (!StartPagePrinter(handle)) {
      int code = Marshal.GetLastWin32Error();
      EndDocPrinter(handle);
      return "PAGE " + win32(code) + " name=" + exact;
    }
    int written;
    bool ok = WritePrinter(handle, data, data.Length, out written);
    int writeCode = ok ? 0 : Marshal.GetLastWin32Error();
    EndPagePrinter(handle);
    EndDocPrinter(handle);
    if (!ok || written != data.Length) return "WRITE " + written + "/" + data.Length + " " + win32(writeCode) + " name=" + exact;
    return "OK " + job + " " + written + " | " + exact;
  }
  static string sendOne(string exact, string port, byte[] data, out int startCode) {
    startCode = 0;
    IntPtr handle;
    string plainOpen = tryOpen(exact, false, out handle);
    if (plainOpen != null) {
      string rawOpen = tryOpen(exact, true, out handle);
      if (rawOpen != null) return "OPEN " + plainOpen + " name=" + exact + " port=" + port;
    }
    string sent = writeDoc(handle, exact, port, data, out startCode);
    if (sent.StartsWith("OK")) {
      releaseSession();
      sessionHandle = handle;
      sessionPrinter = exact;
      return sent;
    }
    if (handle != IntPtr.Zero) ClosePrinter(handle);
    return sent;
  }
  public static string Deliver(string printer, byte[] data) {
    if (sessionHandle != IntPtr.Zero && !string.Equals(sessionPrinter, printer ?? "", StringComparison.OrdinalIgnoreCase)) releaseSession();
    if (sessionHandle != IntPtr.Zero) {
      int heldCode;
      string again = writeDoc(sessionHandle, sessionPrinter, "", data, out heldCode);
      if (again.StartsWith("OK")) return again;
      releaseSession();
    }
    if (!string.IsNullOrEmpty(printer)) {
      int directCode;
      string direct = sendOne(printer, "", data, out directCode);
      if (direct.StartsWith("OK")) return direct;
    }
    var names = new List<string>();
    var ports = new List<string>();
    collect(printer, names, ports);
    if (names.Count == 0) {
      names.Add(printer ?? "");
      ports.Add("");
    }
    string last = "START 0 tidak ada printer";
    for (int index = 0; index < names.Count; index++) {
      int code;
      string result = sendOne(names[index], ports[index], data, out code);
      if (result.StartsWith("OK")) return result;
      last = result;
      if (result.StartsWith("PAGE") || result.StartsWith("WRITE")) break;
    }
    for (int index = 0; index < ports.Count; index++) {
      string port = ports[index] ?? "";
      if (!port.Trim().StartsWith("USB", StringComparison.OrdinalIgnoreCase)) continue;
      string portResult = writePort(port, data);
      if (portResult.StartsWith("OK")) return portResult;
      last = last + " | " + portResult;
      break;
    }
    return last;
  }
}
"@
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line -eq "EXIT") { break }
  if ($line.Length -eq 0) { continue }
  try {
    $job = $line | ConvertFrom-Json
    $bytes = [System.IO.File]::ReadAllBytes([string]$job.file)
    $result = [MentariRawSend]::Deliver([string]$job.printer, $bytes)
    [Console]::Out.WriteLine($result)
  } catch {
    $text = $_.Exception.Message -replace "[\r\n]+", " "
    [Console]::Out.WriteLine("ERR $text")
  }
  [Console]::Out.Flush()
}
