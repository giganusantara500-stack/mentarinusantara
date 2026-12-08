const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const http = require("http");
const path = require("path");

const APP_URL = process.env.LOKET_APP_URL || "https://mentarinusantara.giganusantara500.workers.dev/#/loket-login";
const APP_ORIGIN = new URL(APP_URL).origin;
const DESKTOP_PACKAGE = require("./package.json");
const APP_VERSION = DESKTOP_PACKAGE.version;
const FEED_URL = feedUrl();
const WINDOW_TITLE = "Mentari Nusantara";

const pageOptions = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  devTools: false,
  webSecurity: true,
};

let mainWindow = null;
let contentView = null;

function isAllowedUrl(raw) {
  if (!raw || raw === "about:blank" || raw.startsWith("about:blank")) return true;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol === "about:" || parsed.protocol === "blob:" || parsed.protocol === "data:") return true;
  return parsed.origin === APP_ORIGIN;
}

function pageContents() {
  return contentView && !contentView.webContents.isDestroyed() ? contentView.webContents : null;
}

function sendMaximized() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const page = pageContents();
  if (page) page.send("window-maximized", mainWindow.isMaximized());
}

function layout() {
  if (!mainWindow || mainWindow.isDestroyed() || !contentView) return;
  const [width, height] = mainWindow.getContentSize();
  contentView.setBounds({ x: 0, y: 0, width, height: Math.max(0, height) });
}

function blockDevTools(contents) {
  contents.on("devtools-opened", () => contents.closeDevTools());
  contents.on("before-input-event", (event, input) => {
    const key = String(input.key || "").toLowerCase();
    const chord = input.control && input.shift && (key === "i" || key === "j" || key === "c");
    if (key === "f12" || chord || (input.control && key === "u")) event.preventDefault();
  });
}

function harden(contents) {
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedUrl(url)) return { action: "deny" };
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        title: WINDOW_TITLE,
        parent: undefined,
        modal: false,
        frame: true,
        fullscreen: false,
        autoHideMenuBar: true,
        width: 980,
        height: 760,
        webPreferences: pageOptions,
      },
    };
  });
  contents.on("did-create-window", (child) => {
    child.setAutoHideMenuBar(true);
    child.setMenuBarVisibility(false);
    child.setTitle(WINDOW_TITLE);
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
      mainWindow.maximize();
    }
  });
  blockDevTools(contents);
}

function reveal(win) {
  if (win.isDestroyed()) return;
  if (!win.isVisible()) win.show();
  if (!win.isMaximized()) win.maximize();
  layout();
  sendMaximized();
}

function createWindow() {
  const win = new BaseWindow({
    title: WINDOW_TITLE,
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    show: false,
    backgroundColor: "#0f172a",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "build", "icon.png"),
  });
  mainWindow = win;

  contentView = new WebContentsView({
    webPreferences: {
      ...pageOptions,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  contentView.setBackgroundColor("#0f172a");
  win.contentView.addChildView(contentView);
  layout();

  const relayout = () => {
    layout();
    sendMaximized();
  };
  win.on("resize", relayout);
  win.on("maximize", relayout);
  win.on("unmaximize", relayout);
  win.on("enter-full-screen", relayout);
  win.on("leave-full-screen", relayout);
  win.on("show", relayout);

  contentView.webContents.on("page-title-updated", (event) => {
    event.preventDefault();
    win.setTitle(WINDOW_TITLE);
  });
  const installPrintHook = () => {
    const contents = contentView && contentView.webContents;
    if (!contents || contents.isDestroyed()) return;
    const frame = contents.mainFrame || contents;
    frame.executeJavaScript(`(() => {
      const run = function () {
        const api = window.loketDesktop;
        if (!api || typeof api.printSlip !== "function") return;
        const pending = window.__mentariPrintJob;
        if (pending && pending.html) {
          const sent = api.printSlip(pending);
          if (sent && typeof sent.finally === "function") sent.finally(() => window.dispatchEvent(new Event("afterprint")));
          return;
        }
        if (typeof api.printPage === "function") {
          const sent = api.printPage();
          if (sent && typeof sent.finally === "function") sent.finally(() => window.dispatchEvent(new Event("afterprint")));
        }
      };
      try {
        Object.defineProperty(window, "print", { configurable: true, writable: true, value: run });
      } catch (error) {
        window.print = run;
      }
      window.__mentariPrintHook = "direct";
    })()`).catch(() => undefined);
  };
  contentView.webContents.on("dom-ready", installPrintHook);
  contentView.webContents.on("did-finish-load", () => {
    reveal(win);
    sendMaximized();
    installPrintHook();
    scheduleBootUpdate();
    void printerList(contentView.webContents);
  });
  contentView.webContents.on("did-fail-load", (_event, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    reveal(win);
    if (!isAllowedUrl(url) && url !== APP_URL) return;
    setTimeout(() => {
      if (!contentView.webContents.isDestroyed()) contentView.webContents.loadURL(APP_URL);
    }, 4000);
  });

  contentView.webContents.loadURL(APP_URL);
  win.on("closed", () => {
    mainWindow = null;
    contentView = null;
  });
}

function shellWindow(event) {
  const page = pageContents();
  if (!mainWindow || mainWindow.isDestroyed() || !page || !event.sender || event.sender.id !== page.id) return null;
  return mainWindow;
}

ipcMain.on("window-minimize", (event) => {
  shellWindow(event)?.minimize();
});

ipcMain.on("window-maximize-toggle", (event) => {
  const win = shellWindow(event);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  sendMaximized();
});

ipcMain.on("window-close", (event) => {
  shellWindow(event)?.close();
});

ipcMain.on("window-chrome-ready", (event) => {
  if (!shellWindow(event)) return;
  sendMaximized();
});

function normalizePrinter(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function readPrintJob(job) {
  if (!job || typeof job.html !== "string") return null;
  const html = job.html;
  if (html.length < 40 || html.length > 4_000_000) return null;
  const widthMm = Number(job.widthMm);
  const heightMm = Number(job.heightMm);
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm)) return null;
  if (widthMm < 40 || widthMm > 300 || heightMm < 20 || heightMm > 400) return null;
  const deviceName = typeof job.deviceName === "string" ? job.deviceName.trim().slice(0, 120) : "";
  const text = typeof job.text === "string" ? job.text.slice(0, 1_500_000) : "";
  const lines = Math.max(8, Math.min(40, Number(job.lines) || 16));
  return { html, text, lines, widthMm, heightMm, deviceName, silent: job.silent !== false };
}

const DRAFT_COLUMNS = 78;

function asciiLine(value) {
  const text = String(value || "").replace(/[^\x20-\x7E]/g, " ").trimEnd();
  return text.length > DRAFT_COLUMNS ? text.slice(0, DRAFT_COLUMNS).trimEnd() : text;
}

function firmDraftLine(value) {
  return /TOTAL|RPTAG|RP TAG|NOMINAL|SEGI PELUNASAN|SEGI PEMBELIAN|STRUK PEMBAYARAN|STRUK PEMBELIAN/.test(value);
}

function draftBuffer(text, lineCount, heightMm) {
  const slips = String(text || "").split("\f").map((item) => item.replace(/^\n+|\n+$/g, "")).filter((item) => item.length > 0);
  const target = Math.round((heightMm / 25.4) * 216);
  let spacing = 39;
  let pad = target - lineCount * spacing;
  if (pad < 0) {
    spacing = Math.max(30, Math.floor(target / lineCount));
    pad = Math.max(0, target - lineCount * spacing);
  }
  if (pad > 255) pad = 255;
  const chunks = [Buffer.from([0x1b, 0x40, 0x1b, 0x78, 0x00, 0x1b, 0x55, 0x00, 0x1b, 0x50, 0x12, 0x1b, 0x57, 0x00, 0x1b, 0x6c, 0x00, 0x1b, 0x46, 0x1b, 0x33, spacing])];
  const pushFeed = (units) => {
    let left = units;
    while (left > 0) {
      const step = Math.min(255, left);
      chunks.push(Buffer.from([0x1b, 0x4a, step]));
      left -= step;
    }
  };
  for (const slip of slips) {
    const rows = slip.split("\n");
    let blankUnits = 0;
    for (let index = 0; index < lineCount; index += 1) {
      const line = asciiLine(rows[index] || "");
      if (!line) {
        blankUnits += spacing;
        continue;
      }
      if (blankUnits) {
        pushFeed(blankUnits);
        blankUnits = 0;
      }
      if (firmDraftLine(line)) chunks.push(Buffer.from([0x1b, 0x45]));
      chunks.push(Buffer.from(`${line}\r\n`, "ascii"));
      if (firmDraftLine(line)) chunks.push(Buffer.from([0x1b, 0x46]));
    }
    pushFeed(blankUnits + pad);
  }
  return Buffer.concat(chunks);
}

const RAW_SENDER_SOURCE = `using System;
using System.IO;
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
  static int Main(string[] args) {
    if (args.Length < 1 || args[0].Length == 0) return 2;
    using (var input = Console.OpenStandardInput())
    using (var memory = new MemoryStream()) {
      input.CopyTo(memory);
      byte[] data = memory.ToArray();
      if (data.Length == 0) return 2;
      return Send(args[0], data) ? 0 : 1;
    }
  }
  public static bool Send(string printer, byte[] data) {
    IntPtr handle;
    if (!OpenPrinter(printer, out handle, IntPtr.Zero)) return false;
    try {
      DOCINFOW info = new DOCINFOW();
      info.pDocName = "Struk";
      info.pDataType = "RAW";
      if (StartDocPrinter(handle, 1, info) == 0) return false;
      if (!StartPagePrinter(handle)) { EndDocPrinter(handle); return false; }
      int written;
      bool ok = WritePrinter(handle, data, data.Length, out written);
      EndPagePrinter(handle);
      EndDocPrinter(handle);
      return ok && written == data.Length;
    } finally { ClosePrinter(handle); }
  }
}
`;

let rawSenderPromise = null;

function compilerPath() {
  const roots = [
    process.env.WINDIR || "C:\\Windows",
  ];
  const names = ["Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe", "Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"];
  for (const root of roots) {
    for (const name of names) {
      const file = path.join(root, name);
      if (fs.existsSync(file)) return file;
    }
  }
  return "";
}

function ensureRawSender() {
  if (!rawSenderPromise) {
    rawSenderPromise = compileRawSender().catch(() => "");
  }
  return rawSenderPromise;
}

async function compileRawSender() {
  const dir = path.join(app.getPath("userData"), "print");
  const exe = path.join(dir, "mentari-rawprint.exe");
  const source = path.join(dir, "mentari-rawprint.cs");
  try {
    await fs.promises.access(exe);
    return exe;
  } catch { /* susun sekali */ }
  const csc = compilerPath();
  if (!csc) return "";
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(source, RAW_SENDER_SOURCE, "utf8");
  const compiled = await new Promise((resolve) => {
    const child = spawn(csc, ["/nologo", "/optimize+", "/out:" + exe, source], { windowsHide: true });
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 20000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  if (!compiled) {
    await fs.promises.rm(exe, { force: true }).catch(() => undefined);
    return "";
  }
  return exe;
}

function spawnRaw(command, args, buffer) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 20000);
    const done = (ok) => {
      clearTimeout(timer);
      resolve(ok);
    };
    child.on("exit", (code) => done(code === 0));
    child.on("error", () => done(false));
    if (!child.stdin) {
      done(false);
      return;
    }
    child.stdin.on("error", () => undefined);
    child.stdin.end(buffer);
  });
}

async function sendRawDraft(printerName, buffer) {
  const exe = await ensureRawSender();
  if (exe) return spawnRaw(exe, [printerName], buffer);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const file = path.join(app.getPath("temp"), `mentari-draft-${stamp}.bin`);
  const scriptFile = path.join(app.getPath("temp"), `mentari-draft-${stamp}.ps1`);
  const script = "$bytes = [System.IO.File]::ReadAllBytes($args[0])\nAdd-Type -TypeDefinition @'\n" + RAW_SENDER_SOURCE + "'@\nif (-not [MentariRawSend]::Send($args[1], $bytes)) { exit 1 }\n";
  try {
    await fs.promises.writeFile(file, buffer);
    await fs.promises.writeFile(scriptFile, script, "utf8");
    return await new Promise((resolve) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile, file, printerName], { windowsHide: true });
      const timer = setTimeout(() => {
        child.kill();
        resolve(false);
      }, 20000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
  } finally {
    fs.promises.rm(file, { force: true }).catch(() => undefined);
    fs.promises.rm(scriptFile, { force: true }).catch(() => undefined);
  }
}

function matchPrinter(printers, wanted) {
  const list = Array.isArray(printers) ? printers : [];
  const needle = normalizePrinter(wanted);
  if (needle) {
    const exact = list.find((item) => normalizePrinter(item.name) === needle || normalizePrinter(item.displayName) === needle);
    if (exact) return exact;
    const partial = list.find((item) => {
      const name = normalizePrinter(item.name);
      const display = normalizePrinter(item.displayName);
      return (name && (name.includes(needle) || needle.includes(name))) || (display && (display.includes(needle) || needle.includes(display)));
    });
    if (partial) return partial;
  }
  return list.find((item) => item.isDefault) || null;
}

function paperFromFormat(format) {
  if (format === "STRUK/4" || format === "STRUK/2T-HALF") return { widthMm: 210, heightMm: 74 };
  if (format === "STRUK/3") return { widthMm: 210, heightMm: 99 };
  if (format === "STRUK/3T-HALF") return { widthMm: 210, heightMm: 49.5 };
  if (format === "STRUK/2" || format === "STRUK/2T") return { widthMm: 210, heightMm: 148.5 };
  if (format === "TERMAL") return { widthMm: 80, heightMm: 96 };
  return null;
}

function printOptions(silent, deviceName, size, dpi) {
  const options = {
    silent,
    printBackground: !silent,
    margins: { marginType: "none" },
    landscape: false,
    copies: 1,
  };
  if (deviceName) options.deviceName = deviceName;
  if (dpi) options.dpi = { horizontal: dpi, vertical: dpi };
  if (size) {
    options.pageSize = {
      width: Math.round(size.widthMm * 1000),
      height: Math.round(size.heightMm * 1000),
    };
  } else if (silent) {
    options.usePrinterDefaultPageSize = true;
  }
  return options;
}

function logPrint(message, detail) {
  console.error("[loket-print]", message, detail || "");
}

function sendToPrinter(contents, options, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), timeoutMs || 12000);
    try {
      contents.print(options, (success, failureReason) => {
        clearTimeout(timer);
        resolve({ ok: Boolean(success), reason: failureReason || "" });
      });
    } catch (error) {
      clearTimeout(timer);
      resolve({ ok: false, reason: String(error && error.message ? error.message : error) });
    }
  });
}

let preferredAttempt = null;
let printerCache = { at: 0, list: [] };

async function printerList(page) {
  if (Date.now() - printerCache.at < 20000 && printerCache.list.length) return printerCache.list;
  try {
    printerCache = { at: Date.now(), list: await page.getPrintersAsync() };
  } catch {
    printerCache = { at: Date.now(), list: [] };
  }
  return printerCache.list;
}

async function silentPrint(contents, deviceName, size) {
  const attempts = [];
  if (preferredAttempt) attempts.push(Object.assign({ label: "pengaturan terakhir", timeout: 8000 }, preferredAttempt));
  attempts.push(
    { deviceName, size, dpi: 180, timeout: 6000, label: "ukuran struk" },
    { deviceName, size, dpi: 0, timeout: 6000, label: "ukuran struk ulang" },
    { deviceName, size: null, dpi: 0, timeout: 10000, label: "kertas bawaan printer" },
    { deviceName: "", size, dpi: 0, timeout: 6000, label: "printer default, ukuran struk" },
    { deviceName: "", size: null, dpi: 0, timeout: 10000, label: "printer default" },
  );
  let last = { ok: false, reason: "Print job failed", printer: deviceName || "" };
  const seen = new Set();
  for (const attempt of attempts) {
    const key = `${attempt.deviceName || ""}|${attempt.size ? "size" : "default"}|${attempt.dpi || 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const options = printOptions(true, attempt.deviceName, attempt.size, attempt.dpi);
    const result = await sendToPrinter(contents, options, attempt.timeout);
    const printer = options.deviceName || deviceName || "printer default";
    last = { ok: result.ok, reason: result.reason || last.reason, printer };
    logPrint(result.ok ? "terkirim" : "gagal", { label: attempt.label, printer, reason: result.reason || "" });
    if (result.ok) {
      preferredAttempt = { deviceName: attempt.deviceName, size: attempt.size, dpi: attempt.dpi || 0 };
      return last;
    }
  }
  return last;
}

async function printPrepared(page, job) {
  const listed = printerList(page);
  const printWin = new BrowserWindow({
    show: false,
    frame: false,
    skipTaskbar: true,
    width: 900,
    height: 420,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const loadJob = async () => {
    const dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(job.html);
    try {
      await printWin.loadURL(dataUrl);
    } catch (loadError) {
      logPrint("muat data url gagal", loadError && loadError.message ? loadError.message : loadError);
      await printWin.loadURL("about:blank");
      await printWin.webContents.executeJavaScript(`document.open();document.write(${JSON.stringify(job.html)});document.close();true;`);
    }
    await Promise.race([
      printWin.webContents.executeJavaScript("document.fonts && document.fonts.ready ? document.fonts.ready.then(function () { return true; }) : true").catch(function () { return true; }),
      new Promise((resolve) => setTimeout(resolve, 80)),
    ]);
  };
  try {
    const [printers] = await Promise.all([listed, loadJob()]);
    if (!printers.length) logPrint("daftar printer kosong, coba printer default", job.deviceName);
    const device = matchPrinter(printers, job.deviceName);
    const deviceName = device && device.name ? device.name : "";
    if (!job.silent) {
      const dialog = await sendToPrinter(printWin.webContents, printOptions(false, deviceName, { widthMm: job.widthMm, heightMm: job.heightMm }, 0), 20000);
      if (dialog.ok) await new Promise((resolve) => setTimeout(resolve, 700));
      return { ok: dialog.ok, reason: dialog.reason || "", printer: deviceName || "printer default" };
    }
    const sent = await silentPrint(printWin.webContents, deviceName, { widthMm: job.widthMm, heightMm: job.heightMm });
    if (sent.ok) await new Promise((resolve) => setTimeout(resolve, 500));
    return sent;
  } catch (error) {
    const reason = error && error.message ? error.message : "Print job failed";
    logPrint("exception", reason);
    return { ok: false, reason, printer: job.deviceName || "" };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

const draftPrinterAlias = new Map();

async function sendDraftJob(page, job) {
  const buffer = draftBuffer(job.text, job.lines, job.heightMm);
  const wanted = job.deviceName || "";
  const cached = printerCache.list.length ? matchPrinter(printerCache.list, wanted) : null;
  const firstName = draftPrinterAlias.get(wanted) || (cached && cached.name) || wanted;
  if (firstName) {
    const sent = await sendRawDraft(firstName, buffer);
    if (sent) {
      draftPrinterAlias.set(wanted, firstName);
      return { ok: true, printer: firstName };
    }
  }
  const printers = await printerList(page);
  const device = matchPrinter(printers, wanted);
  const deviceName = device && device.name ? device.name : "";
  if (deviceName && deviceName !== firstName) {
    const sent = await sendRawDraft(deviceName, buffer);
    if (sent) {
      draftPrinterAlias.set(wanted, deviceName);
      return { ok: true, printer: deviceName };
    }
  }
  logPrint("draft langsung gagal, lanjut gambar", deviceName || firstName);
  return { ok: false, printer: deviceName || firstName || "" };
}

async function printSlipJob(event, raw) {
  const page = pageContents();
  if (!page || !event.sender || event.sender.id !== page.id) return { ok: false };
  const job = readPrintJob(raw);
  if (!job) return { ok: false };
  if (job.silent && job.text && job.heightMm === 74 && job.widthMm === 210) {
    const sent = await sendDraftJob(page, job);
    if (sent.ok) return sent;
    if (!job.html.includes("mentari-slip-root")) return { ok: false, reason: "draft gagal", printer: sent.printer || "" };
  }
  return printPrepared(page, job);
}

async function printCurrentPage(event) {
  const page = pageContents();
  if (!page || !event.sender || event.sender.id !== page.id) return { ok: false };
  let job = null;
  try {
    const reader = page.mainFrame || page;
    job = await reader.executeJavaScript(`(() => {
      const keys = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.indexOf("mentari-printer-setting:") === 0) keys.push(key);
      }
      const preferred = keys.find((key) => key !== "mentari-printer-setting:loket") || keys[0];
      let settings = null;
      if (preferred) {
        try { settings = JSON.parse(localStorage.getItem(preferred) || "null"); } catch (error) { settings = null; }
      }
      const root = document.getElementById("mentari-slip-root");
      const style = document.getElementById("mentari-slip-style");
      const markup = root ? root.innerHTML : "";
      if (!markup) return null;
      const format = settings && settings.format ? settings.format : "STRUK/4";
      const kind = settings && settings.kind ? settings.kind : "dotmatrix";
      let widthMm = 210;
      let heightMm = 74;
      if (format === "STRUK/3") heightMm = 99;
      else if (format === "STRUK/3T-HALF") heightMm = 49.5;
      else if (format === "STRUK/2" || format === "STRUK/2T") heightMm = 148.5;
      else if (format === "TERMAL") { widthMm = 80; heightMm = 96; }
      else if (format === "INKJET" || format === "INKJET-SUMMARY") heightMm = 297;
      const css = style ? style.textContent : "";
      const html = "<!doctype html><html><head><meta charset=\\"utf-8\\"><title> </title><style>" + css + "</style></head><body>" + markup + "</body></html>";
      return {
        html,
        deviceName: settings && settings.printer ? settings.printer : "",
        widthMm,
        heightMm,
        silent: kind !== "tinta" && kind !== "pdf",
      };
    })()`);
  } catch {
    job = null;
  }
  const ready = readPrintJob(job);
  if (!ready) return { ok: false };
  return printPrepared(page, ready);
}

let printQueue = Promise.resolve();
function queuePrint(task) {
  const run = printQueue.then(task);
  printQueue = run.then(() => undefined, () => undefined);
  return run;
}

ipcMain.handle("loket-print-slip", (event, job) => queuePrint(() => printSlipJob(event, job)));
ipcMain.handle("loket-print-page", (event) => queuePrint(() => printCurrentPage(event)));

function feedUrl() {
  const publish = DESKTOP_PACKAGE.build && DESKTOP_PACKAGE.build.publish;
  const entry = Array.isArray(publish) ? publish.find((item) => item && item.url) : publish;
  const raw = entry && entry.url ? String(entry.url) : `${APP_ORIGIN}/desktop/`;
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function compareVersion(left, right) {
  const a = String(left || "").split(".").map((part) => parseInt(part, 10) || 0);
  const b = String(right || "").split(".").map((part) => parseInt(part, 10) || 0);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const av = a[index] || 0;
    const bv = b[index] || 0;
    if (av > bv) return 1;
    if (av < bv) return -1;
  }
  return 0;
}

let lastStatus = null;
let updateInflight = null;
let lastUpdateResult = null;
let pendingRelease = null;
let updateMode = "";
let bootUpdateDone = false;
let bootUpdateScheduled = false;

function publishStatus(status) {
  lastStatus = status;
  const page = pageContents();
  if (page && !page.isDestroyed()) page.send("app-update-status", status);
}

function scheduleBootUpdate() {
  if (bootUpdateScheduled) return;
  bootUpdateScheduled = true;
  setTimeout(() => {
    void runUpdate(false);
  }, 1600);
}

function requestText(raw, redirects = 0) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(raw);
    } catch (error) {
      reject(error);
      return;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      reject(new Error("Alamat tidak aman"));
      return;
    }
    const lib = target.protocol === "https:" ? https : http;
    const req = lib.get(target, { headers: { "User-Agent": "MentariNusantara-Loket" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 5) {
          reject(new Error("Terlalu banyak pengalihan"));
          return;
        }
        const next = new URL(res.headers.location, target).toString();
        if (!allowedDownload(next) && new URL(next).origin !== APP_ORIGIN) {
          reject(new Error("Alamat pembaruan tidak dikenal"));
          return;
        }
        requestText(next, redirects + 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        if (res.statusCode !== 200) reject(new Error("HTTP " + res.statusCode));
        else resolve(Buffer.concat(chunks));
      });
    });
    req.on("error", reject);
  });
}

function allowedHost(hostname) {
  const appHost = new URL(APP_ORIGIN).hostname;
  let feedHost = "";
  try { feedHost = new URL(FEED_URL).hostname; } catch { feedHost = ""; }
  return hostname === appHost
    || hostname === feedHost
    || hostname === "github.com"
    || hostname.endsWith(".github.com")
    || hostname.endsWith(".githubusercontent.com");
}

function allowedDownload(raw) {
  if (!raw) return "";
  try {
    const parsed = new URL(raw, FEED_URL);
    if (parsed.protocol !== "https:" || !allowedHost(parsed.hostname)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function parseLatestYml(text) {
  const source = String(text || "");
  const pick = (name) => {
    const match = source.match(new RegExp(`^${name}:\\s*['"]?([^'"\\n#]+)['"]?\\s*$`, "m"));
    return match ? match[1].trim() : "";
  };
  const fileUrl = (source.match(/^\s*-?\s*url:\s*['"]?([^'"\n#]+)['"]?\s*$/m) || [])[1] || pick("path");
  const sizeMatch = source.match(/^\s*size:\s*(\d+)\s*$/m);
  return {
    version: pick("version"),
    url: fileUrl ? fileUrl.trim() : "",
    sha512: pick("sha512"),
    size: sizeMatch ? Number(sizeMatch[1]) : 0,
    minVersion: pick("minVersion"),
  };
}

function asRelease(raw, base) {
  const version = String(raw && raw.version || "").trim();
  if (!version) return null;
  let url = String(raw.url || raw.path || "").trim();
  if (url && !/^https:\/\//i.test(url)) {
    try { url = new URL(url, base).toString(); } catch { url = ""; }
  }
  return {
    version,
    url,
    sha512: String(raw.sha512 || "").replace(/\s+/g, ""),
    size: Number(raw.size) || 0,
    minVersion: String(raw.minVersion || "").trim(),
  };
}

function floorVersion(feeds) {
  return feeds.reduce((floor, item) => {
    if (!item.minVersion) return floor;
    if (!floor || compareVersion(item.minVersion, floor) > 0) return item.minVersion;
    return floor;
  }, "");
}

function downloadMessage(percent) {
  const head = "Sedang mengunduh & memasang pembaruan, mohon tunggu...";
  return percent > 0 && percent < 100 ? `${head} ${percent}%` : head;
}

function preferRelease(best, item) {
  if (!item) return best;
  if (!best) return item;
  const diff = compareVersion(item.version, best.version);
  if (diff > 0) return item;
  if (diff < 0) return best;
  if (!best.url && item.url) return item;
  return best;
}

async function readReleaseFeeds() {
  const found = [];
  try {
    const body = await requestText(new URL("latest.yml", FEED_URL).toString());
    const release = asRelease(parseLatestYml(body.toString("utf8")), FEED_URL);
    if (release) found.push(release);
  } catch { /* feed berikutnya */ }
  try {
    const body = await requestText(new URL("/desktop-release.json", APP_ORIGIN).toString());
    const release = asRelease(JSON.parse(body.toString("utf8")), FEED_URL);
    if (release) found.push(release);
  } catch { /* tidak ada daftar cadangan */ }
  return found;
}

function downloadTo(raw, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const pull = (url, redirects) => {
      let target;
      try { target = new URL(url); } catch (error) { reject(error); return; }
      const lib = target.protocol === "https:" ? https : http;
      const req = lib.get(target, { headers: { "User-Agent": "MentariNusantara-Loket" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 5) { reject(new Error("Terlalu banyak pengalihan")); return; }
          const next = new URL(res.headers.location, target).toString();
          if (!allowedDownload(next)) { reject(new Error("Alamat pembaruan tidak dikenal")); return; }
          pull(next, redirects + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("HTTP " + res.statusCode));
          return;
        }
        const total = Number(res.headers["content-length"]) || 0;
        const file = fs.createWriteStream(dest);
        let received = 0;
        let lastSent = 0;
        res.on("data", (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (now - lastSent < 250) return;
          lastSent = now;
          const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
          onProgress(percent);
        });
        res.pipe(file);
        file.on("finish", () => file.close(() => {
          onProgress(100);
          resolve(received);
        }));
        file.on("error", reject);
      });
      req.setTimeout(120_000, () => req.destroy(new Error("Unduhan terputus")));
      req.on("error", reject);
    };
    pull(raw, 0);
  });
}

function fileSha512(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha512");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("base64")));
    stream.on("error", reject);
  });
}

function finishUpdate(result, phase) {
  const resolved = phase || (result.updating ? "install" : result.available ? "available" : result.ok ? "done" : "error");
  publishStatus({
    phase: resolved,
    message: result.message,
    percent: result.updating ? 100 : 0,
    required: Boolean(result.required),
    version: result.version || "",
  });
  lastUpdateResult = result;
  return result;
}

async function performCheck(announceCurrent) {
  publishStatus({ phase: "check", message: "Memeriksa pembaruan...", percent: 0, required: false, version: "" });
  const feeds = await readReleaseFeeds();
  if (feeds.length === 0) {
    pendingRelease = null;
    return finishUpdate({ ok: false, message: "Pembaruan belum bisa dicek. Periksa koneksi internet. Aplikasi tetap bisa dipakai." });
  }
  const newest = feeds.reduce((best, item) => preferRelease(best, item), null);
  const minimum = floorVersion(feeds);
  const required = Boolean(minimum) && compareVersion(APP_VERSION, minimum) < 0;
  if (!newest || compareVersion(newest.version, APP_VERSION) <= 0) {
    pendingRelease = null;
    if (!announceCurrent) {
      const current = { ok: true, required, message: "" };
      publishStatus({ phase: "idle", message: "", percent: 0, required, version: APP_VERSION });
      lastUpdateResult = current;
      return current;
    }
    return finishUpdate({ ok: true, required, version: APP_VERSION, message: `Aplikasi sudah yang terbaru (${APP_VERSION}). Tidak perlu dihapus atau dipasang ulang.` });
  }
  const download = allowedDownload(newest.url);
  if (!download) {
    pendingRelease = null;
    const message = required
      ? `Pembaruan wajib ${newest.version} sedang disiapkan. Aplikasi tetap bisa dipakai. Tidak perlu menghapus aplikasi lama.`
      : `Tersedia Pembaruan Aplikasi Mentari Nusantara (Versi ${newest.version}). Berkas pemasangan sedang disiapkan. Tidak perlu menghapus aplikasi lama.`;
    return finishUpdate({ ok: false, required, version: newest.version, message });
  }
  pendingRelease = { version: newest.version, download, sha512: newest.sha512, size: newest.size, required };
  if (required && updateMode !== "install") return performInstall();
  return finishUpdate({
    ok: true,
    available: true,
    required,
    version: newest.version,
    message: `Tersedia Pembaruan Aplikasi Mentari Nusantara (Versi ${newest.version})`,
  }, "available");
}

async function performInstall() {
  if (!pendingRelease) {
    const checked = await performCheck(true);
    if (!pendingRelease) return checked;
  }
  const release = pendingRelease;
  pendingRelease = null;
  const dest = path.join(app.getPath("temp"), `MentariNusantara-Loket-Setup-${release.version}.exe`);
  const part = `${dest}.download`;
  publishStatus({ phase: "download", message: downloadMessage(0), percent: 0, required: release.required, version: release.version });
  try {
    await fs.promises.rm(part, { force: true }).catch(() => undefined);
    await downloadTo(release.download, part, (percent) => {
      publishStatus({ phase: "download", message: downloadMessage(percent), percent, required: release.required, version: release.version });
    });
    const stat = await fs.promises.stat(part);
    if (stat.size < 200_000 || (release.size > 0 && stat.size + 4096 < release.size)) {
      await fs.promises.rm(part, { force: true }).catch(() => undefined);
      return finishUpdate({ ok: false, version: release.version, message: "Berkas pembaruan belum lengkap. Aplikasi lama tetap dipakai. Tidak perlu dihapus." });
    }
    if (release.sha512) {
      const hash = await fileSha512(part);
      if (hash !== release.sha512) {
        await fs.promises.rm(part, { force: true }).catch(() => undefined);
        return finishUpdate({ ok: false, version: release.version, message: "Berkas pembaruan tidak cocok. Aplikasi lama tetap dipakai. Tidak perlu dihapus." });
      }
    }
    await fs.promises.rm(dest, { force: true }).catch(() => undefined);
    await fs.promises.rename(part, dest);
  } catch {
    await fs.promises.rm(part, { force: true }).catch(() => undefined);
    pendingRelease = release;
    return finishUpdate({ ok: false, available: true, required: release.required, version: release.version, message: "Pembaruan belum terunduh. Periksa koneksi internet, lalu klik Perbarui Sekarang lagi." });
  }
  return installDownloaded(dest, release.required, release.version);
}

function installDownloaded(file, required, version) {
  const message = "Sedang mengunduh & memasang pembaruan, mohon tunggu...";
  publishStatus({ phase: "install", message, percent: 100, required: Boolean(required), version: version || "" });
  let child;
  try {
    child = spawn(file, ["/S", "--force-run"], { detached: true, stdio: "ignore", windowsHide: true });
  } catch {
    return finishUpdate({ ok: false, version, message: "Pembaruan sudah terunduh, tetapi belum terpasang. Tutup aplikasi lalu buka lagi. Tidak perlu menghapus aplikasi lama." });
  }
  child.on("error", () => undefined);
  if (!child.pid) {
    return finishUpdate({ ok: false, version, message: "Pembaruan sudah terunduh, tetapi belum terpasang. Tutup aplikasi lalu buka lagi. Tidak perlu menghapus aplikasi lama." });
  }
  child.unref();
  setTimeout(() => app.quit(), 800);
  return finishUpdate({ ok: true, updating: true, required: Boolean(required), version, message });
}

function updateFailed() {
  return finishUpdate({
    ok: false,
    message: "Pembaruan belum bisa dicek. Periksa koneksi internet. Aplikasi tetap bisa dipakai.",
  });
}

function runUpdate(interactive) {
  if (interactive) {
    if (updateMode === "install" && updateInflight) return updateInflight;
    const after = updateInflight || Promise.resolve();
    updateMode = "install";
    const job = after.then(() => performInstall(), () => performInstall()).catch(() => updateFailed());
    updateInflight = job.finally(() => {
      updateInflight = null;
      updateMode = "";
      bootUpdateDone = true;
    });
    return updateInflight;
  }
  if (updateInflight) return updateInflight;
  if (bootUpdateDone && lastUpdateResult) return Promise.resolve(lastUpdateResult);
  updateMode = "check";
  updateInflight = performCheck(false).catch(() => updateFailed()).finally(() => {
    if (updateMode === "check") {
      updateInflight = null;
      updateMode = "";
      bootUpdateDone = true;
    }
  });
  return updateInflight;
}

ipcMain.handle("app-version", (event) => {
  if (!shellWindow(event)) return "";
  return APP_VERSION;
});

ipcMain.handle("app-update-status", (event) => {
  if (!shellWindow(event)) return null;
  return lastStatus;
});

ipcMain.handle("app-update", (event, interactive) => {
  if (!shellWindow(event)) return { ok: false, message: "Pembaruan hanya dapat dijalankan dari aplikasi desktop." };
  return runUpdate(interactive === true);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  app.on("web-contents-created", (_event, contents) => harden(contents));
  void ensureRawSender();
  createWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});
