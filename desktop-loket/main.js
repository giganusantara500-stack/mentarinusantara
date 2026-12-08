const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain } = require("electron");
const { spawn } = require("child_process");
const fs = require("fs");
const https = require("https");
const http = require("http");
const path = require("path");

const APP_URL = process.env.LOKET_APP_URL || "https://mentarinusantara.giganusantara500.workers.dev/#/loket-login";
const APP_ORIGIN = new URL(APP_URL).origin;
const APP_VERSION = require("./package.json").version;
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
  if (html.length < 40 || html.length > 2_000_000) return null;
  const widthMm = Number(job.widthMm);
  const heightMm = Number(job.heightMm);
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm)) return null;
  if (widthMm < 40 || widthMm > 300 || heightMm < 20 || heightMm > 400) return null;
  const deviceName = typeof job.deviceName === "string" ? job.deviceName.trim().slice(0, 120) : "";
  return { html, widthMm, heightMm, deviceName, silent: job.silent !== false };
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

function printOptions(silent, deviceName, size) {
  const options = {
    silent,
    printBackground: true,
    margins: { marginType: "none" },
    landscape: false,
    copies: 1,
  };
  if (deviceName) options.deviceName = deviceName;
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

function sendToPrinter(contents, options) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), 25000);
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

async function silentPrint(contents, deviceName, size) {
  const attempts = [
    { deviceName, size, label: "ukuran struk" },
    { deviceName, size: null, label: "kertas bawaan printer" },
    { deviceName: "", size, label: "printer default, ukuran struk" },
    { deviceName: "", size: null, label: "printer default" },
  ];
  let last = { ok: false, reason: "Print job failed", printer: deviceName || "" };
  for (const attempt of attempts) {
    const options = printOptions(true, attempt.deviceName, attempt.size);
    const result = await sendToPrinter(contents, options);
    const printer = options.deviceName || deviceName || "printer default";
    last = { ok: result.ok, reason: result.reason || last.reason, printer };
    logPrint(result.ok ? "terkirim" : "gagal", { label: attempt.label, printer, reason: result.reason || "" });
    if (result.ok) return last;
  }
  return last;
}

async function printPrepared(page, job) {
  let printers = [];
  try {
    printers = await page.getPrintersAsync();
  } catch {
    printers = [];
  }
  if (printers.length === 0) logPrint("daftar printer kosong, coba printer default", job.deviceName);
  const device = matchPrinter(printers, job.deviceName);
  const deviceName = device && device.name ? device.name : "";
  const printWin = new BrowserWindow({
    show: false,
    frame: false,
    skipTaskbar: true,
    width: 900,
    height: 700,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    const dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(job.html);
    try {
      await printWin.loadURL(dataUrl);
    } catch (loadError) {
      logPrint("muat data url gagal", loadError && loadError.message ? loadError.message : loadError);
      await printWin.loadURL("about:blank");
      await printWin.webContents.executeJavaScript(`document.open();document.write(${JSON.stringify(job.html)});document.close();true;`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!job.silent) {
      const dialog = await sendToPrinter(printWin.webContents, printOptions(false, deviceName, { widthMm: job.widthMm, heightMm: job.heightMm }));
      if (dialog.ok) await new Promise((resolve) => setTimeout(resolve, 1200));
      return { ok: dialog.ok, reason: dialog.reason || "", printer: deviceName || "printer default" };
    }
    const sent = await silentPrint(printWin.webContents, deviceName, { widthMm: job.widthMm, heightMm: job.heightMm });
    if (sent.ok) await new Promise((resolve) => setTimeout(resolve, 1500));
    return sent;
  } catch (error) {
    const reason = error && error.message ? error.message : "Print job failed";
    logPrint("exception", reason);
    return { ok: false, reason, printer: deviceName };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

async function printSlipJob(event, raw) {
  const page = pageContents();
  if (!page || !event.sender || event.sender.id !== page.id) return { ok: false };
  const job = readPrintJob(raw);
  if (!job) return { ok: false };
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

function requestText(raw) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(raw);
    } catch (error) {
      reject(error);
      return;
    }
    const lib = target.protocol === "https:" ? https : http;
    const req = lib.get(target, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        requestText(new URL(res.headers.location, target).toString()).then(resolve, reject);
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

function allowedDownload(raw) {
  if (!raw) return "";
  try {
    const parsed = new URL(raw, APP_ORIGIN);
    if (parsed.protocol !== "https:") return "";
    const host = parsed.hostname;
    const appHost = new URL(APP_ORIGIN).hostname;
    if (host === appHost || host === "github.com" || host.endsWith(".githubusercontent.com")) return parsed.toString();
    return "";
  } catch {
    return "";
  }
}

async function installDownloaded(file, version) {
  const child = spawn(file, ["/S", "--force-run"], { detached: true, stdio: "ignore" });
  child.unref();
  setTimeout(() => app.quit(), 600);
  return {
    ok: true,
    updating: true,
    message: `Memasang versi ${version}. Aplikasi tertutup sebentar, berkas diganti, lalu Mentari Nusantara terbuka lagi.`,
  };
}

ipcMain.handle("app-version", (event) => {
  if (!shellWindow(event)) return "";
  return APP_VERSION;
});

ipcMain.handle("app-update", async (event) => {
  if (!shellWindow(event)) return { ok: false, message: "Pembaruan hanya dapat dijalankan dari aplikasi desktop." };
  const manual = "Jalankan file MentariNusantara-Loket-Setup.exe dengan klik dua kali. Installer menutup aplikasi lama, mengganti berkas, lalu membuka versi terbaru.";
  let release = null;
  try {
    const body = await requestText(new URL("/desktop-release.json", APP_ORIGIN).toString());
    release = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false, message: `Pembaruan belum dapat diperiksa. ${manual}` };
  }
  const latest = String(release && release.version || "").trim();
  if (!latest || compareVersion(latest, APP_VERSION) <= 0) {
    return { ok: true, reload: true, message: `Aplikasi desktop sudah versi terbaru (${APP_VERSION}). Halaman loket akan dimuat ulang.` };
  }
  const download = allowedDownload(release && release.url);
  if (!download) {
    const notes = release && release.notes ? String(release.notes) : manual;
    return { ok: false, message: `Versi ${latest} tersedia. ${notes}` };
  }
  const dest = path.join(app.getPath("temp"), "MentariNusantara-Loket-Setup.exe");
  try {
    const file = await requestText(download);
    if (!file || file.length < 200_000) return { ok: false, message: `Berkas versi ${latest} belum lengkap. ${manual}` };
    await fs.promises.writeFile(dest, file);
  } catch {
    return { ok: false, message: `Versi ${latest} belum terunduh. ${manual}` };
  }
  return installDownloaded(dest, latest);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  app.on("web-contents-created", (_event, contents) => harden(contents));
  createWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});
