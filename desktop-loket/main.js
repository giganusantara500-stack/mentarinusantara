const { app, BrowserWindow, Menu, ipcMain, session, dialog } = require("electron");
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
const gotSingleInstance = app.requestSingleInstanceLock();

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

function fromLoketPage(event) {
  const page = pageContents();
  if (!page || !event || !event.sender || event.sender.isDestroyed()) return false;
  if (event.sender.id === page.id) return true;
  const host = event.sender.hostWebContents;
  if (host && !host.isDestroyed() && host.id === page.id) return true;
  try {
    const url = event.sender.getURL();
    return Boolean(url && isAllowedUrl(url) && new URL(url).origin === APP_ORIGIN);
  } catch {
    return false;
  }
}

function sendMaximized() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const page = pageContents();
  if (page) page.send("window-maximized", mainWindow.isMaximized());
}

function layout() {
  sendMaximized();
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
  const win = new BrowserWindow({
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
    webPreferences: {
      ...pageOptions,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  mainWindow = win;
  contentView = win;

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
        window.dispatchEvent(new CustomEvent("mentari-print-failed", {
          detail: "window.print dimatikan di aplikasi desktop. Tes Print dotmatrix hanya mengirim data RAW ke spooler Windows.",
        }));
        window.dispatchEvent(new Event("afterprint"));
      };
      try {
        Object.defineProperty(window, "print", { configurable: true, writable: true, value: run });
      } catch (error) {
        window.print = run;
      }
      window.__mentariPrintHook = "raw-only";
    })()`).catch(() => undefined);
  };
  contentView.webContents.on("dom-ready", installPrintHook);
  let styledRetry = false;
  contentView.webContents.on("did-finish-load", () => {
    reveal(win);
    sendMaximized();
    installPrintHook();
    scheduleBootUpdate();
    void printerList(contentView.webContents);
    const contents = contentView && contentView.webContents;
    if (styledRetry || !contents || contents.isDestroyed()) return;
    contents.executeJavaScript(`(() => {
      try {
        return [...document.styleSheets].some((sheet) => sheet.cssRules && sheet.cssRules.length > 20);
      } catch (error) {
        return false;
      }
    })()`).then((styled) => {
      const current = contentView && contentView.webContents;
      if (styled || styledRetry || !current || current.isDestroyed()) return;
      styledRetry = true;
      current.reloadIgnoringCache();
    }).catch(() => undefined);
  });
  contentView.webContents.on("did-fail-load", (_event, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    reveal(win);
    if (!isAllowedUrl(url) && url !== APP_URL) return;
    setTimeout(() => {
      if (!contentView.webContents.isDestroyed()) contentView.webContents.loadURL(APP_URL, {
        extraHeaders: "pragma: no-cache\r\ncache-control: no-cache\r\n",
      });
    }, 4000);
  });

  contentView.webContents.loadURL(APP_URL, {
    extraHeaders: "pragma: no-cache\r\ncache-control: no-cache\r\n",
  });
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

const DRAFT_COLUMNS = 75;

function asciiLine(value) {
  const text = String(value || "").replace(/[^\x20-\x7E]/g, " ").trimEnd();
  return text.length > DRAFT_COLUMNS ? text.slice(0, DRAFT_COLUMNS).trimEnd() : text;
}

function firmDraftLine(value) {
  return /TOTAL|RPTAG|RP TAG|NOMINAL|ADMIN BANK|TARIF\/DAYA|STAND METER|IDPEL|NAMA|NOMOR METER|STROM\/TOKEN|TAGIHAN LISTRIK|TOKEN LISTRIK|NONTAGLIS|SEGI PELUNASAN|SEGI PEMBELIAN|STRUK PEMBAYARAN|STRUK PEMBELIAN/.test(value) || /^\s*\d{4,10}-\d{4,10}\s*$/.test(value) || /^\d{4}(?: \d{4}){3,5}$/.test(String(value || "").trim());
}

const PRINT_PROFILE_DEFAULTS = {
  quarterMm: 74.25,
  quarterToleranceMm: 0.3,
  quarterUnitsNumerator: 160380,
  quarterUnitsDenominator: 254,
  unitsPerInch: 216,
  mmPerInch: 25.4,
};

let printProfile = { ...PRINT_PROFILE_DEFAULTS };

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) return fallback;
  return number;
}

function clampPrintProfile(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const next = {
    quarterMm: clampNumber(source.quarterMm, 50, 120, PRINT_PROFILE_DEFAULTS.quarterMm),
    quarterToleranceMm: clampNumber(source.quarterToleranceMm, 0.05, 2, PRINT_PROFILE_DEFAULTS.quarterToleranceMm),
    quarterUnitsNumerator: clampNumber(source.quarterUnitsNumerator, 1000, 500000, PRINT_PROFILE_DEFAULTS.quarterUnitsNumerator),
    quarterUnitsDenominator: clampNumber(source.quarterUnitsDenominator, 1, 10000, PRINT_PROFILE_DEFAULTS.quarterUnitsDenominator),
    unitsPerInch: clampNumber(source.unitsPerInch, 60, 360, PRINT_PROFILE_DEFAULTS.unitsPerInch),
    mmPerInch: clampNumber(source.mmPerInch, 20, 30, PRINT_PROFILE_DEFAULTS.mmPerInch),
  };
  const perSlip = next.quarterUnitsNumerator / next.quarterUnitsDenominator;
  if (!(perSlip >= 400 && perSlip <= 1600)) return { ...PRINT_PROFILE_DEFAULTS };
  return next;
}

function printProfilePath() {
  return path.join(app.getPath("userData"), "print-profile.json");
}

function readCachedPrintProfile() {
  try {
    printProfile = clampPrintProfile(JSON.parse(fs.readFileSync(printProfilePath(), "utf8")));
  } catch {
    printProfile = { ...PRINT_PROFILE_DEFAULTS };
  }
}

async function refreshPrintProfile() {
  try {
    const body = await requestText(new URL("/desktop-print.json", APP_ORIGIN).toString());
    const next = clampPrintProfile(JSON.parse(body.toString("utf8")));
    printProfile = next;
    fs.mkdirSync(path.dirname(printProfilePath()), { recursive: true });
    fs.writeFileSync(printProfilePath(), JSON.stringify(next));
  } catch {
    // Angka bawaan atau cache terakhir tetap dipakai bila server belum terjangkau.
  }
}

function quarterSheet(heightMm) {
  return Math.abs(Number(heightMm) - printProfile.quarterMm) <= printProfile.quarterToleranceMm;
}

function bandEnd(slipCount, heightMm) {
  if (quarterSheet(heightMm)) return Math.round((slipCount * printProfile.quarterUnitsNumerator) / printProfile.quarterUnitsDenominator);
  return Math.round((slipCount * heightMm * printProfile.unitsPerInch) / printProfile.mmPerInch);
}

function tokenWide(line) {
  const match = /^(\d{4}(?: \d{4}){3,5})$/.exec(String(line || "").trim());
  if (!match) return null;
  if (match[1].length * 2 > DRAFT_COLUMNS) return null;
  return match;
}

let draftPrimed = false;

function pushFeed(chunks, units) {
  let left = Math.max(0, units);
  while (left > 0) {
    const step = Math.min(255, left);
    chunks.push(Buffer.from([0x1b, 0x4a, step]));
    left -= step;
  }
}

function draftBuffer(text, lineCount, heightMm) {
  const slips = String(text || "").split("\f").map((item) => item.replace(/^\n+|\n+$/g, "")).filter((item) => /[A-Za-z0-9]/.test(item));
  const init = [0x1b, 0x4f, 0x1b, 0x6c, 0x00, 0x1b, 0x78, 0x00, 0x1b, 0x55, 0x00, 0x1b, 0x50, 0x12, 0x1b, 0x46];
  const chunks = [Buffer.from(init)];
  const quarter = quarterSheet(heightMm);
  let cursor = 0;
  slips.forEach((slip, index) => {
    const start = cursor;
    const end = bandEnd(index + 1, heightMm);
    const budget = Math.max(lineCount, end - start);
    const base = Math.floor(budget / lineCount);
    let rest = budget - base * lineCount;
    const steps = [];
    let used = 0;
    for (let row = 0; row < lineCount; row += 1) {
      let step = base + (rest > 0 ? 1 : 0);
      if (rest > 0) rest -= 1;
      if (row === lineCount - 1) step = Math.max(1, budget - used);
      step = Math.max(1, Math.min(255, step));
      used += step;
      steps.push(step);
    }
    const rows = [];
    const source = slip.split("\n");
    for (let row = 0; row < lineCount; row += 1) rows.push(asciiLine(source[row] || ""));
    let first = rows.findIndex((line) => line);
    if (first < 0) first = 0;
    let last = lineCount - 1;
    while (last > first && !rows[last]) last -= 1;
    if (quarter) {
      let sent = 0;
      for (let row = first; row <= last; row += 1) {
        writeDraftLine(chunks, rows[row], steps[row]);
        sent += steps[row];
      }
      if (budget > sent) pushFeed(chunks, budget - sent);
      cursor = end;
    } else {
      for (let row = 0; row < lineCount; row += 1) writeDraftLine(chunks, rows[row], steps[row]);
      cursor = used < budget ? start + used : end;
    }
  });
  return Buffer.concat(chunks);
}

function writeDraftLine(chunks, line, step) {
  const wide = tokenWide(line);
  const firm = Boolean(line && firmDraftLine(line));
  if (firm) chunks.push(Buffer.from([0x1b, 0x45]));
  chunks.push(Buffer.from([0x1b, 0x33, step]));
  if (wide) {
    chunks.push(Buffer.from([0x1b, 0x57, 0x01]));
    chunks.push(Buffer.from(wide[1], "ascii"));
    chunks.push(Buffer.from([0x1b, 0x57, 0x00, 0x0d, 0x0a]));
  } else {
    chunks.push(Buffer.from(`${line}\r\n`, "ascii"));
  }
  if (firm) chunks.push(Buffer.from([0x1b, 0x46]));
}

let spooler = null;

function explainSpool(line, printerName) {
  const text = String(line || "").trim();
  if (text.startsWith("OPEN")) return `Gagal ke spooler (${text}). OpenPrinter tidak menemukan "${printerName}" dengan nama persis di Windows.`;
  if (text.startsWith("START")) {
    const deleted = /1905/.test(text) ? " GetLastError 1905 artinya antrean printer itu sudah dihapus Windows." : "";
    return `Gagal ke spooler (${text}).${deleted} StartDocPrinter gagal untuk "${printerName}".`;
  }
  if (text.startsWith("PAGE") || text.startsWith("WRITE") || text.startsWith("PORT")) return `Gagal ke spooler (${text}). ${printerName} menolak data cetak.`;
  if (text === "TIMEOUT") return "Gagal ke spooler (TIMEOUT). Spooler tidak menjawab.";
  if (text === "EXIT") return "Gagal ke spooler (EXIT). Pengirim cetak berhenti sebelum data masuk.";
  if (text.startsWith("ERR")) return `Gagal ke spooler (${text}).`;
  return `Gagal ke spooler (${text || "tidak ada jawaban"}).`;
}

function spoolScriptFile() {
  const dir = path.join(app.getPath("userData"), "print");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, "raw-spool-v5.ps1");
  fs.copyFileSync(path.join(__dirname, "raw-spool.ps1"), dest);
  return dest;
}

function startSpooler() {
  const scriptFile = spoolScriptFile();
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const state = { child, buffer: "", pending: null, err: "" };
  let readySettled = false;
  let rejectReady = () => undefined;
  const ready = new Promise((resolve, reject) => {
    rejectReady = reject;
    const timer = setTimeout(() => {
      if (readySettled) return;
      readySettled = true;
      reject(new Error("Pengirim cetak belum siap"));
    }, 20000);
    child.stdout.on("data", (chunk) => {
      state.buffer += chunk.toString("utf8").replace(/^\uFEFF/, "");
      let nl = state.buffer.indexOf("\n");
      while (nl >= 0) {
        const line = state.buffer.slice(0, nl).replace(/\r$/, "").trim();
        state.buffer = state.buffer.slice(nl + 1);
        nl = state.buffer.indexOf("\n");
        if (!line) continue;
        if (line === "READY") {
          if (!readySettled) {
            readySettled = true;
            clearTimeout(timer);
            resolve();
          }
          continue;
        }
        if (state.pending) {
          const current = state.pending;
          state.pending = null;
          clearTimeout(current.timer);
          current.resolve(line);
        }
      }
    });
  });
  child.stderr.on("data", (chunk) => {
    state.err += chunk.toString("utf8");
    logPrint("spooler", chunk.toString("utf8").trim());
  });
  child.on("exit", () => {
    if (state.pending) {
      clearTimeout(state.pending.timer);
      state.pending.resolve("EXIT");
      state.pending = null;
    }
    if (!readySettled) {
      readySettled = true;
      const detail = state.err.replace(/\s+/g, " ").trim().slice(0, 180);
      rejectReady(new Error(detail || "Pengirim cetak berhenti sebelum siap"));
    }
    if (spooler && spooler.child === child) spooler = null;
  });
  child.on("error", (error) => {
    if (!readySettled) {
      readySettled = true;
      rejectReady(error);
    }
    if (spooler && spooler.child === child) spooler = null;
  });
  child.stdin.on("error", () => undefined);
  const send = (file, printer) => ready.then(() => new Promise((resolve) => {
    const timer = setTimeout(() => resolve("TIMEOUT"), 20000);
    state.pending = { resolve, timer };
    child.stdin.write(`${JSON.stringify({ file, printer })}\n`);
  }));
  spooler = { child, ready, send };
  return spooler;
}

function ensureSpooler() {
  if (!spooler || spooler.child.exitCode != null || spooler.child.killed) startSpooler();
  return spooler;
}

function bufferHasText(buffer) {
  let marks = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index];
    if ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a)) marks += 1;
    if (marks >= 8) return true;
  }
  return false;
}

async function sendRawDraft(printerName, buffer) {
  if (!printerName) return { ok: false, reason: "Nama printer masih kosong." };
  if (!buffer || !buffer.length || !bufferHasText(buffer)) return { ok: false, reason: "Data struk kosong, tidak dikirim ke printer." };
  const file = path.join(app.getPath("temp"), `mentari-draft-${Date.now()}-${Math.floor(Math.random() * 1000)}.bin`);
  await fs.promises.writeFile(file, buffer);
  try {
    const line = await ensureSpooler().send(file, printerName);
    if (String(line || "").startsWith("OK")) {
      const text = String(line).trim();
      if (text.startsWith("OK PORT")) {
        const bytes = text.split(/\s+/)[2] || String(buffer.length);
        return { ok: true, printer: printerName, reason: `Masuk port Windows: ${printerName}. ${bytes} byte.` };
      }
      const split = text.slice(2).split("|");
      const head = (split[0] || "").trim().split(/\s+/);
      const actual = (split[1] || printerName).trim() || printerName;
      const jobId = head[0] || "-";
      const bytes = head[1] || String(buffer.length);
      return { ok: true, printer: actual, reason: `Masuk spooler Windows: ${actual}. Antrian job ${jobId}, ${bytes} byte.` };
    }
    return { ok: false, reason: explainSpool(line, printerName) };
  } catch (error) {
    spooler = null;
    return { ok: false, reason: error && error.message ? error.message : "Pengiriman cetak gagal." };
  } finally {
    fs.promises.rm(file, { force: true }).catch(() => undefined);
  }
}

function namedPrinter(printers, wanted) {
  const list = Array.isArray(printers) ? printers : [];
  const needle = normalizePrinter(wanted);
  if (!needle || needle === "printerwindows") return null;
  const exact = list.find((item) => normalizePrinter(item.name) === needle || normalizePrinter(item.displayName) === needle);
  if (exact) return exact;
  return list.find((item) => {
    const name = normalizePrinter(item.name);
    const display = normalizePrinter(item.displayName);
    const hit = (value) => value && (value.includes(needle) || needle.includes(value));
    return hit(name) || hit(display);
  }) || null;
}

function matchPrinter(printers, wanted) {
  return namedPrinter(printers, wanted) || (Array.isArray(printers) ? printers : []).find((item) => item.isDefault) || null;
}

function paperFromFormat(format) {
  if (format === "STRUK/4" || format === "STRUK/2T-HALF") return { widthMm: 210, heightMm: 74.25 };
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

function describePrintFailure(failureReason, detail) {
  const name = String(failureReason || "").trim() || "tanpa failureReason";
  const lead = /cancel|timeout/i.test(name) ? "Cetak dibatalkan" : "Cetak gagal";
  return `${lead} (failureReason: ${name}). ${detail}`;
}

function sendToPrinter(contents, options, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs || 20000);
    try {
      contents.print(options, (success, failureReason) => {
        finish({ ok: Boolean(success), reason: failureReason || "" });
      });
    } catch (error) {
      finish({ ok: false, reason: String(error && error.message ? error.message : error) });
    }
  });
}

let printerCache = { at: 0, list: [] };

async function printerList(page, force = false) {
  if (!force && Date.now() - printerCache.at < 20000 && printerCache.list.length) return printerCache.list;
  try {
    const list = await page.getPrintersAsync();
    printerCache = { at: Date.now(), list: Array.isArray(list) ? list : [] };
  } catch {
    if (!printerCache.list.length) printerCache = { at: Date.now(), list: [] };
  }
  return printerCache.list;
}

function showPrintSurface(printWin, dialog) {
  if (dialog) {
    printWin.setOpacity(1);
    printWin.show();
    return;
  }
  printWin.setOpacity(0);
  if (typeof printWin.showInactive === "function") printWin.showInactive();
  else printWin.show();
}

async function silentPrint(contents, deviceName) {
  const options = printOptions(true, deviceName, null, 0);
  const result = await sendToPrinter(contents, options, 20000);
  const printer = options.deviceName || deviceName || "printer default";
  logPrint(result.ok ? "terkirim" : "gagal", { printer, reason: result.reason || "" });
  if (result.ok) return { ok: true, reason: result.reason || "", printer };
  return {
    ok: false,
    reason: describePrintFailure(result.reason, "Jendela cetak sudah ditampilkan, ukuran kertas custom 210mm x 74mm tidak dikirim, dan tidak ada percobaan kedua yang membatalkan antrean."),
    printer,
  };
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
    const named = namedPrinter(printers, job.deviceName);
    const device = named || matchPrinter(printers, job.deviceName);
    const deviceName = (named && named.name) || String(job.deviceName || "").trim() || (device && device.name ? device.name : "");
    const quarter = quarterSheet(job.heightMm) && Math.abs(job.widthMm - 210) < 0.2;
    const pageSize = quarter ? null : { widthMm: job.widthMm, heightMm: job.heightMm };
    if (deviceName) {
      showPrintSurface(printWin, false);
      const sent = await sendToPrinter(printWin.webContents, printOptions(true, deviceName, pageSize, 0), 20000);
      if (sent.ok) await new Promise((resolve) => setTimeout(resolve, 500));
      else logPrint("printer pilihan gagal", sent.reason || "");
      return {
        ok: sent.ok,
        reason: sent.ok ? "" : describePrintFailure(sent.reason, "Printer yang dipilih tidak menerima cetakan."),
        printer: deviceName,
      };
    }
    if (!job.silent) {
      showPrintSurface(printWin, true);
      const dialog = await sendToPrinter(printWin.webContents, printOptions(false, deviceName, pageSize, 0), 20000);
      if (dialog.ok) await new Promise((resolve) => setTimeout(resolve, 700));
      else logPrint("dialog gagal", dialog.reason || "");
      return {
        ok: dialog.ok,
        reason: dialog.ok ? "" : describePrintFailure(dialog.reason, "Dialog cetak Windows ditutup atau dibatalkan sebelum struk masuk antrean."),
        printer: deviceName || "printer default",
      };
    }
    showPrintSurface(printWin, false);
    const sent = await silentPrint(printWin.webContents, deviceName);
    if (sent.ok) await new Promise((resolve) => setTimeout(resolve, 500));
    return sent;
  } catch (error) {
    const reason = error && error.message ? error.message : "Print job failed";
    logPrint("exception", reason);
    return { ok: false, reason: describePrintFailure(reason, "Proses cetak berhenti sebelum data masuk spooler."), printer: job.deviceName || "" };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

const draftPrinterAlias = new Map();

async function sendDraftJob(_page, job) {
  const buffer = draftBuffer(job.text, job.lines, job.heightMm);
  const wanted = job.deviceName || "";
  const target = (wanted && draftPrinterAlias.get(wanted)) || wanted;
  if (!target) return { ok: false, reason: "Printer belum dipilih.", printer: "" };
  const sent = await sendRawDraft(target, buffer);
  if (sent.ok) {
    draftPrimed = true;
    const actual = sent.printer || target;
    if (wanted) draftPrinterAlias.set(wanted, actual);
    return { ok: true, printer: actual, reason: sent.reason };
  }
  logPrint("draft langsung gagal", { printer: target, reason: sent.reason });
  return { ok: false, reason: sent.reason, printer: target };
}

async function printSlipJob(event, raw) {
  const page = pageContents();
  if (!page || !fromLoketPage(event)) return { ok: false, reason: "Klik Tes Print tidak sampai ke aplikasi desktop." };
  const job = readPrintJob(raw);
  if (!job) return { ok: false, reason: "Data struk tidak lengkap, tidak dikirim ke spooler." };
  const fullPage = /kolektif-print|DAFTAR TAGIHAN/i.test(job.html) || job.heightMm >= 250;
  if (!fullPage && (job.silent || (job.text && quarterSheet(job.heightMm) && Math.abs(job.widthMm - 210) < 0.2))) {
    if (!job.text || !/[A-Za-z0-9]/.test(job.text)) return { ok: false, reason: "Data struk kosong, tidak dikirim ke printer." };
    return sendDraftJob(page, job);
  }
  return printPrepared(page, job);
}

async function printRawJob(event, raw) {
  const page = pageContents();
  if (!page || !fromLoketPage(event)) return { ok: false, reason: "Klik Tes Print tidak sampai ke pengirim RAW." };
  const text = raw && typeof raw.text === "string" ? raw.text : "";
  const heightMm = Number(raw && raw.heightMm);
  const deviceName = raw && typeof raw.deviceName === "string" ? raw.deviceName.trim().slice(0, 120) : "";
  const lines = Math.max(8, Math.min(40, Number(raw && raw.lines) || 16));
  if (!/[A-Za-z0-9]/.test(text)) return { ok: false, reason: "Data struk kosong, tidak dikirim ke printer." };
  const height = Number.isFinite(heightMm) && heightMm >= 20 && heightMm <= 400 ? heightMm : 74.25;
  return sendDraftJob(page, { text, lines, heightMm: height, deviceName });
}

let printQueue = Promise.resolve();
let printDepth = 0;
let lastPrintAt = 0;
function queuePrint(task) {
  const run = printQueue.then(async () => {
    printDepth += 1;
    lastPrintAt = Date.now();
    try {
      return await task();
    } finally {
      printDepth -= 1;
      lastPrintAt = Date.now();
    }
  });
  printQueue = run.then(() => undefined, () => undefined);
  return run;
}

function printerNames(list) {
  const names = [];
  for (const item of Array.isArray(list) ? list : []) {
    const name = String((item && (item.name || item.displayName)) || "").trim();
    if (name && !names.some((entry) => entry.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  return names;
}

function readPageHtml(raw) {
  const html = raw && typeof raw.html === "string" ? raw.html : "";
  if (html.length < 40 || html.length > 4_000_000) return "";
  return html;
}

function pageFileName(raw) {
  const name = raw && typeof raw.fileName === "string" ? raw.fileName : "daftar-tagihan";
  const safe = name.replace(/[\\/:*?"<>|]+/g, "-").replace(/^\.+/, "").slice(0, 80);
  return safe || "daftar-tagihan";
}

function sheetPaper(raw) {
  const folio = Boolean(raw && (raw.paper === "f4" || (Number(raw.heightMm) >= 320 && Number(raw.widthMm) >= 210 && Number(raw.widthMm) <= 230)));
  return folio
    ? { folio: true, pageSize: { width: 215000, height: 330000 }, pdfSize: { width: 215 / 25.4, height: 330 / 25.4 }, width: 812, height: 1247 }
    : { folio: false, pageSize: "A4", pdfSize: "A4", width: 794, height: 1123 };
}

function pagePrintOptions(silent, deviceName, paper) {
  const options = {
    silent,
    printBackground: true,
    color: true,
    landscape: false,
    copies: 1,
    pageSize: paper.pageSize,
    margins: { marginType: "printableArea" },
  };
  if (deviceName) options.deviceName = deviceName;
  return options;
}

async function loadPrintHtml(printWin, html) {
  await printWin.loadURL("about:blank");
  await printWin.webContents.executeJavaScript(`document.open();document.write(${JSON.stringify(html)});document.close();true;`);
  await Promise.race([
    printWin.webContents.executeJavaScript("document.fonts && document.fonts.ready ? document.fonts.ready.then(function () { return true; }) : true").catch(function () { return true; }),
    new Promise((resolve) => setTimeout(resolve, 250)),
  ]);
}

function openPrintWindow(paper) {
  return new BrowserWindow({
    show: false,
    frame: false,
    skipTaskbar: true,
    width: paper.width,
    height: paper.height,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
}

async function printPageJob(event, raw) {
  const page = pageContents();
  if (!page || !fromLoketPage(event)) return { ok: false, reason: "Cetak daftar hanya dapat dijalankan dari aplikasi desktop." };
  const html = readPageHtml(raw);
  if (!html) return { ok: false, reason: "Daftar tagihan kosong, tidak dikirim ke printer." };
  const wanted = raw && typeof raw.deviceName === "string" ? raw.deviceName.trim().slice(0, 120) : "";
  const printers = await printerList(page, true);
  const named = namedPrinter(printers, wanted);
  const deviceName = (named && named.name) || wanted;
  const paper = sheetPaper(raw);
  const printWin = openPrintWindow(paper);
  try {
    await loadPrintHtml(printWin, html);
    if (!deviceName) {
      return { ok: false, reason: "Printer belum dipilih. Buka Setting Printer, pilih printer, lalu simpan." };
    }
    showPrintSurface(printWin, false);
    const sent = await sendToPrinter(printWin.webContents, pagePrintOptions(true, deviceName, paper), 30000);
    if (sent.ok) return { ok: true, printer: deviceName };
    return {
      ok: false,
      canceled: /cancel/i.test(sent.reason || ""),
      reason: describePrintFailure(sent.reason, "Printer yang dipilih tidak menerima daftar tagihan."),
      printer: deviceName,
    };
  } catch (error) {
    return { ok: false, reason: error && error.message ? error.message : "Cetak daftar tagihan gagal." };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

async function savePageJob(event, raw) {
  const page = pageContents();
  if (!page || !fromLoketPage(event)) return { ok: false, reason: "Simpan daftar hanya dapat dijalankan dari aplikasi desktop." };
  const html = readPageHtml(raw);
  if (!html) return { ok: false, reason: "Daftar tagihan kosong, tidak bisa disimpan." };
  const paper = sheetPaper(raw);
  const printWin = openPrintWindow(paper);
  try {
    await loadPrintHtml(printWin, html);
    const pdf = await printWin.webContents.printToPDF({
      pageSize: paper.pdfSize,
      printBackground: true,
      landscape: false,
      margins: { marginType: "printableArea" },
    });
    const saveOptions = {
      title: "Simpan Daftar Tagihan",
      defaultPath: path.join(app.getPath("documents"), `${pageFileName(raw)}.pdf`),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    };
    const parent = shellWindow(event);
    const picked = parent && !parent.isDestroyed()
      ? await dialog.showSaveDialog(parent, saveOptions)
      : await dialog.showSaveDialog(saveOptions);
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true, reason: "" };
    await fs.promises.writeFile(picked.filePath, pdf);
    return { ok: true, path: picked.filePath };
  } catch (error) {
    return { ok: false, reason: error && error.message ? error.message : "PDF daftar tagihan gagal disimpan." };
  } finally {
    if (!printWin.isDestroyed()) printWin.close();
  }
}

ipcMain.handle("loket-print-raw", (event, job) => queuePrint(() => printRawJob(event, job)));
ipcMain.handle("loket-print-slip", (event, job) => queuePrint(() => printSlipJob(event, job)));
ipcMain.handle("loket-print-page", (event, job) => queuePrint(() => printPageJob(event, job)));
ipcMain.handle("loket-save-page", (event, job) => queuePrint(() => savePageJob(event, job)));
ipcMain.handle("loket-list-printers", async (event) => {
  if (!fromLoketPage(event)) return [];
  const page = pageContents();
  if (!page) return [];
  return printerNames(await printerList(page, true));
});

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
    req.setTimeout(12000, () => req.destroy(new Error("Sambungan internet sedang bermasalah")));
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
  return percent > 0 && percent < 100 ? `Mengunduh pembaruan... ${percent}%` : "Mengunduh pembaruan...";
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

function openDownload(url, headers) {
  return new Promise((resolve, reject) => {
    const visit = (current, hops) => {
      let target;
      try { target = new URL(current); } catch (error) { reject(error); return; }
      const lib = target.protocol === "https:" ? https : http;
      const req = lib.get(target, { headers: { "User-Agent": "MentariNusantara-Loket", ...headers } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (hops >= 5) { reject(new Error("Terlalu banyak pengalihan")); return; }
          const next = new URL(res.headers.location, target).toString();
          if (!allowedDownload(next)) { reject(new Error("Alamat pembaruan tidak dikenal")); return; }
          visit(next, hops + 1);
          return;
        }
        resolve({ res, url: current });
      });
      req.setTimeout(120_000, () => req.destroy(new Error("Unduhan terputus")));
      req.on("error", reject);
    };
    visit(url, 0);
  });
}

function saveStream(res, dest, onData) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    let received = 0;
    let lastSent = 0;
    res.on("data", (chunk) => {
      received += chunk.length;
      const now = Date.now();
      if (!onData || now - lastSent < 250) return;
      lastSent = now;
      onData(received);
    });
    res.pipe(file);
    file.on("finish", () => file.close(() => resolve(received)));
    file.on("error", reject);
    res.on("error", reject);
  });
}

function concatParts(dest, count) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(dest);
    let index = 0;
    const next = () => {
      if (index >= count) {
        out.end(() => resolve());
        return;
      }
      const part = `${dest}.${index}`;
      index += 1;
      if (!fs.existsSync(part)) {
        next();
        return;
      }
      const input = fs.createReadStream(part);
      input.on("error", reject);
      input.on("end", () => {
        fs.promises.rm(part, { force: true }).catch(() => undefined);
        next();
      });
      input.pipe(out, { end: false });
    };
    out.on("error", reject);
    next();
  });
}

function downloadTo(raw, dest, onProgress) {
  const report = (received, total) => {
    const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
    onProgress(percent);
  };
  const whole = (url) => openDownload(url, {}).then(({ res }) => {
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error("HTTP " + res.statusCode);
    }
    const total = Number(res.headers["content-length"]) || 0;
    return saveStream(res, dest, (received) => report(received, total)).then((received) => {
      onProgress(100);
      return received;
    });
  });
  return openDownload(raw, { Range: "bytes=0-0" }).then(({ res, url }) => {
    const ranged = String(res.headers["content-range"] || "");
    const total = Number((ranged.match(/\/(\d+)\s*$/) || [])[1]) || Number(res.headers["content-length"]) || 0;
    if (res.statusCode === 200) {
      return saveStream(res, dest, (received) => report(received, total)).then((received) => {
        onProgress(100);
        return received;
      });
    }
    res.resume();
    if (res.statusCode !== 206 || total < 8 * 1024 * 1024) return whole(url);
    const parts = 4;
    const span = Math.ceil(total / parts);
    const received = [0, 0, 0, 0];
    return Promise.all(Array.from({ length: parts }, (_, index) => {
      const start = index * span;
      const end = Math.min(total - 1, start + span - 1);
      if (start > end) return 0;
      return openDownload(url, { Range: `bytes=${start}-${end}` }).then(({ res: part }) => {
        if (part.statusCode !== 206 && part.statusCode !== 200) {
          part.resume();
          throw new Error("HTTP " + part.statusCode);
        }
        return saveStream(part, `${dest}.${index}`, (count) => {
          received[index] = count;
          report(received.reduce((sum, value) => sum + value, 0), total);
        });
      });
    })).then(() => concatParts(dest, parts)).then(() => {
      onProgress(100);
      return total;
    });
  }).catch(() => whole(raw));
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

async function performCheck() {
  publishStatus({ phase: "check", message: "", percent: 0, required: false, version: "" });
  const feeds = await readReleaseFeeds();
  if (feeds.length === 0) {
    pendingRelease = null;
    return finishUpdate({ ok: false, message: "Sambungan internet sedang bermasalah. Pembaruan belum bisa dicek. Aplikasi tetap bisa dipakai." });
  }
  const newest = feeds.reduce((best, item) => preferRelease(best, item), null);
  const minimum = floorVersion(feeds);
  const required = Boolean(minimum) && compareVersion(APP_VERSION, minimum) < 0;
  if (!newest || compareVersion(newest.version, APP_VERSION) <= 0) {
    pendingRelease = null;
    const current = { ok: true, required, message: "" };
    publishStatus({ phase: "idle", message: "", percent: 0, required, version: APP_VERSION });
    lastUpdateResult = current;
    return current;
  }
  const download = allowedDownload(newest.url);
  if (!download) {
    pendingRelease = null;
    const message = "Pembaruan belum siap. Aplikasi tetap bisa dipakai.";
    return finishUpdate({ ok: false, required, version: newest.version, message });
  }
  pendingRelease = { version: newest.version, download, sha512: newest.sha512, size: newest.size, required };
  if (updateMode === "install") {
    return finishUpdate({
      ok: true,
      available: true,
      required,
      version: newest.version,
      message: "Ada pembaruan aplikasi",
    }, "available");
  }
  return scheduleSilentInstall(required);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bootJitterMs() {
  const override = Number(process.env.LOKET_UPDATE_DELAY_MS);
  if (Number.isFinite(override) && override >= 0) return Math.min(override, 60 * 60 * 1000);
  const seed = crypto.createHash("sha256").update(String(app.getPath("userData"))).digest();
  return seed.readUInt32BE(0) % (15 * 60 * 1000);
}

async function waitForQuietPrinter() {
  const started = Date.now();
  while ((printDepth > 0 || (lastPrintAt > 0 && Date.now() - lastPrintAt < 15_000)) && Date.now() - started < 5 * 60_000) {
    await delay(1000);
  }
}

async function scheduleSilentInstall(required) {
  const release = pendingRelease;
  const wait = required ? 0 : Math.min(bootJitterMs(), 15000);
  const until = Date.now() + wait;
  publishStatus({
    phase: "available",
    message: "Ada pembaruan aplikasi",
    percent: 0,
    required: Boolean(required),
    version: release ? release.version : "",
  });
  while (Date.now() < until && updateMode !== "install") await delay(1000);
  if (updateMode === "install") {
    return finishUpdate({
      ok: true,
      available: true,
      required: Boolean(required),
      version: release ? release.version : "",
      message: "Ada pembaruan aplikasi",
    }, "available");
  }
  await waitForQuietPrinter();
  if (!pendingRelease) {
    return finishUpdate({ ok: true, available: false, required: Boolean(required), version: APP_VERSION, message: "" }, "idle");
  }
  updateMode = "install";
  return performInstall();
}

let installStarted = false;

async function performInstall() {
  if (installStarted) return lastUpdateResult || { ok: true, updating: true, message: "Memasang pembaruan, aplikasi akan memuat ulang..." };
  installStarted = true;
  if (!pendingRelease) {
    const checked = await performCheck();
    if (!pendingRelease) {
      installStarted = false;
      return checked;
    }
  }
  const release = pendingRelease;
  pendingRelease = null;
  const dest = path.join(app.getPath("temp"), `MentariNusantara-Loket-Setup-${release.version}.exe`);
  const part = `${dest}.download`;
  const sameFile = async (file) => {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat || stat.size < 200_000) return false;
    if (release.size > 0 && stat.size !== release.size) return false;
    if (!release.sha512) return true;
    return await fileSha512(file) === release.sha512;
  };
  if (await sameFile(dest)) return installDownloaded(dest, release.required, release.version);
  publishStatus({ phase: "download", message: downloadMessage(0), percent: 0, required: release.required, version: release.version });
  try {
    await fs.promises.rm(part, { force: true }).catch(() => undefined);
    await downloadTo(release.download, part, (percent) => {
      publishStatus({ phase: "download", message: downloadMessage(percent), percent, required: release.required, version: release.version });
    });
    if (!await sameFile(part)) {
      await fs.promises.rm(part, { force: true }).catch(() => undefined);
      pendingRelease = release;
      installStarted = false;
      return finishUpdate({ ok: false, version: release.version, message: "Pembaruan belum bisa dipasang. Aplikasi tetap bisa dipakai." });
    }
    await fs.promises.rm(dest, { force: true }).catch(() => undefined);
    await fs.promises.rename(part, dest);
  } catch {
    await fs.promises.rm(part, { force: true }).catch(() => undefined);
    pendingRelease = release;
    installStarted = false;
    return finishUpdate({ ok: false, required: release.required, version: release.version, message: "Unduhan belum selesai. Periksa internet, lalu tekan Perbarui lagi." });
  }
  return installDownloaded(dest, release.required, release.version);
}

function installDownloaded(file, required, version) {
  const message = "Memasang pembaruan, aplikasi akan memuat ulang...";
  publishStatus({ phase: "install", message, percent: 100, required: Boolean(required), version: version || "" });
  const setup = String(file || "").replace(/"/g, "");
  const installed = String(process.execPath || "").replace(/"/g, "");
  const image = path.basename(installed);
  const cmd = path.join(app.getPath("temp"), "mentari-update-run.cmd");
  const script = [
    "@echo off",
    "setlocal EnableExtensions",
    "cd /d \"%TEMP%\"",
    `set "PID=${process.pid}"`,
    `set "IMG=${image}"`,
    `set "SETUP=${setup}"`,
    `set "APP=${installed}"`,
    "set /a TRIES=0",
    ":waitpid",
    "set /a TRIES+=1",
    "tasklist /FI \"PID eq %PID%\" /FO CSV /NH 2>nul | findstr /B /I /C:\"\\\"%IMG%\\\"\" >nul",
    "if errorlevel 1 goto killrest",
    "if %TRIES% GEQ 30 goto killrest",
    "ping 127.0.0.1 -n 2 >nul",
    "goto waitpid",
    ":killrest",
    "taskkill /F /PID %PID% >nul 2>&1",
    "taskkill /F /IM \"%IMG%\" >nul 2>&1",
    "set /a TRIES=0",
    ":waitimg",
    "set /a TRIES+=1",
    "tasklist /FI \"IMAGENAME eq %IMG%\" /NH 2>nul | findstr /I /C:\"%IMG%\" >nul",
    "if errorlevel 1 goto runsetup",
    "if %TRIES% GEQ 15 goto runsetup",
    "ping 127.0.0.1 -n 2 >nul",
    "taskkill /F /IM \"%IMG%\" >nul 2>&1",
    "goto waitimg",
    ":runsetup",
    "ping 127.0.0.1 -n 2 >nul",
    "if not exist \"%SETUP%\" goto reopen",
    "\"%SETUP%\" /S --force-run",
    "if not errorlevel 1 goto done",
    ":reopen",
    "if exist \"%APP%\" start \"\" \"%APP%\"",
    ":done",
    "",
  ].join("\r\n");
  try {
    fs.writeFileSync(cmd, script);
    const child = spawn("cmd.exe", ["/d", "/c", cmd], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: app.getPath("temp"),
    });
    child.once("error", () => undefined);
    child.unref();
  } catch {
    return finishUpdate({ ok: false, version, message: "Pembaruan sudah diunduh. Tutup aplikasi, lalu buka lagi." });
  }
  try {
    if (spooler && spooler.child && spooler.child.exitCode == null) spooler.child.kill();
  } catch {
    // Pengirim cetak tidak boleh menahan berkas instalasi.
  }
  setTimeout(() => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    } catch {
      // Jendela sudah tertutup.
    }
    app.exit(0);
  }, 400);
  return finishUpdate({ ok: true, updating: true, required: Boolean(required), version, message });
}

function updateFailed() {
  return finishUpdate({
    ok: false,
    message: "Sambungan internet sedang bermasalah. Pembaruan belum bisa dicek. Aplikasi tetap bisa dipakai.",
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
  updateInflight = performCheck().catch(() => updateFailed()).finally(() => {
    updateInflight = null;
    updateMode = "";
    bootUpdateDone = true;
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

async function refreshWebCache() {
  const marker = path.join(app.getPath("userData"), "web-cache-stamp.txt");
  const stamp = `${APP_VERSION}:raw-only`;
  let previous = "";
  try {
    previous = fs.readFileSync(marker, "utf8");
  } catch {
    previous = "";
  }
  if (previous === stamp) return;
  const ses = session.defaultSession;
  await ses.clearCache();
  await ses.clearStorageData({ storages: ["serviceworkers", "cachestorage"] });
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, stamp);
}

if (!gotSingleInstance) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const win = mainWindow;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstance) return;
  Menu.setApplicationMenu(null);
  app.on("web-contents-created", (_event, contents) => harden(contents));
  ensureSpooler();
  readCachedPrintProfile();
  void refreshPrintProfile();
  setInterval(() => {
    void refreshPrintProfile();
  }, 10 * 60 * 1000);
  setInterval(() => {
    if (updateInflight || updateMode) return;
    bootUpdateDone = false;
    void runUpdate(false);
  }, 6 * 60 * 60 * 1000);
  try {
    await refreshWebCache();
  } catch {
    // Jendela tetap dibuka bila cache lama tidak bisa dibersihkan.
  }
  createWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});
