$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class MentariRawSend {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern int StartDocPrinter(IntPtr h, int lvl, DOCINFOW i);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr h, byte[] b, int c, out int w);
  public static string Deliver(string printer, byte[] data) {
    IntPtr handle;
    if (!OpenPrinter(printer, out handle, IntPtr.Zero)) return "OPEN " + Marshal.GetLastWin32Error();
    try {
      DOCINFOW info = new DOCINFOW();
      info.pDocName = "Struk";
      info.pDataType = "RAW";
      int job = StartDocPrinter(handle, 1, info);
      if (job == 0) return "START " + Marshal.GetLastWin32Error();
      if (!StartPagePrinter(handle)) { EndDocPrinter(handle); return "PAGE " + Marshal.GetLastWin32Error(); }
      int written;
      bool ok = WritePrinter(handle, data, data.Length, out written);
      EndPagePrinter(handle);
      EndDocPrinter(handle);
      if (!ok || written != data.Length) return "WRITE " + written + "/" + data.Length + " " + Marshal.GetLastWin32Error();
      return "OK " + job + " " + written;
    } finally { ClosePrinter(handle); }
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
