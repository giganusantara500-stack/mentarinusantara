import { Capacitor } from '@capacitor/core';
import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { isNetworkFailure, NETWORK_HINT } from './lib/apiBase';
import './index.css';

function applyHandsetClass() {
  const narrow = window.matchMedia('(max-width: 840px)').matches;
  const android = Capacitor.getPlatform() === 'android';
  const handset = narrow || android;
  document.documentElement.classList.toggle('handset', handset);
  document.documentElement.classList.toggle('mentari-dark', handset && localStorage.getItem('mentari-dark') === '1');
}

function watchHandset() {
  applyHandsetClass();
  const media = window.matchMedia('(max-width: 840px)');
  media.addEventListener('change', applyHandsetClass);
  return () => media.removeEventListener('change', applyHandsetClass);
}

watchHandset();

const phoneWindow = window as Window & { mentariBack?: () => "home" | "exit"; mentariCloseOverlay?: () => boolean; mentariDepositOpen?: boolean };
phoneWindow.mentariBack = () => {
  const pdf = document.getElementById("mentari-pdf-view");
  if (pdf) {
    pdf.remove();
    return "home";
  }
  if (document.getElementById("mentari-deposit") || phoneWindow.mentariDepositOpen) {
    phoneWindow.mentariDepositOpen = false;
    if (!phoneWindow.mentariCloseOverlay?.()) {
      document.querySelector<HTMLButtonElement>("#mentari-deposit button")?.click();
    }
    return "home";
  }
  if (phoneWindow.mentariCloseOverlay?.()) return "home";
  const path = (window.location.hash || "#/meja").replace(/^#/, "").split("?")[0];
  if (path === "/meja" || path === "/loket-login" || path === "/login") return "exit";
  window.location.hash = "/meja";
  return "home";
};

function showNetworkNotice() {
  const paint = () => {
    if (document.getElementById('mentari-network')) return;
    const bar = document.createElement('div');
    bar.id = 'mentari-network';
    bar.setAttribute('style', 'position:fixed;top:12px;left:12px;right:12px;z-index:2147483646;display:flex;gap:12px;align-items:center;justify-content:space-between;border:1px solid #fcd34d;border-radius:12px;background:#fffbeb;color:#78350f;padding:12px 14px;font:14px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px rgba(15,23,42,.12);');
    const text = document.createElement('p');
    text.setAttribute('style', 'margin:0;font-weight:700;');
    text.textContent = NETWORK_HINT;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Coba lagi';
    retry.setAttribute('style', 'height:36px;border:0;border-radius:10px;background:#0f172a;color:#fff;padding:0 12px;font-weight:800;');
    retry.onclick = () => window.location.reload();
    bar.append(text, retry);
    document.body.appendChild(bar);
  };
  if (document.body) paint();
  else document.addEventListener('DOMContentLoaded', paint, { once: true });
}

function showCrash(message: string, detail: string) {
  if (isNetworkFailure(message) || isNetworkFailure(detail)) {
    showNetworkNotice();
    return;
  }
  const paint = () => {
    let box = document.getElementById('crash-overlay');
    if (!box) {
      box = document.createElement('div');
      box.id = 'crash-overlay';
      box.setAttribute('style', [
        'position:fixed',
        'inset:0',
        'z-index:2147483647',
        'overflow:auto',
        'box-sizing:border-box',
        'margin:0',
        'padding:16px',
        'background:#0f172a',
        'color:#fee2e2',
        'font:13px/1.45 ui-monospace,monospace',
        'white-space:pre-wrap',
        'word-break:break-word',
      ].join(';'));
      document.body.appendChild(box);
    }
    const block = document.createElement('pre');
    block.setAttribute('style', 'margin:0 0 16px;padding:12px;border:1px solid #fecaca;border-radius:8px;background:#111827;color:#fee2e2;white-space:pre-wrap;word-break:break-word;');
    block.textContent = `${message}\n\n${detail}`.trim();
    box.appendChild(block);
  };
  if (document.body) paint();
  else document.addEventListener('DOMContentLoaded', paint, { once: true });
}

window.onerror = (message, source, lineno, colno, error) => {
  const err = error instanceof Error ? error : null;
  if (isNetworkFailure(message) || isNetworkFailure(err)) {
    showNetworkNotice();
    return true;
  }
  const where = `${source || 'unknown'}:${lineno ?? 0}:${colno ?? 0}`;
  showCrash(String(message), [where, err?.stack || ''].filter(Boolean).join('\n'));
  return false;
};

window.onunhandledrejection = (event) => {
  const reason = event.reason;
  if (isNetworkFailure(reason)) {
    event.preventDefault();
    showNetworkNotice();
    return;
  }
  if (reason instanceof Error) {
    showCrash(reason.message || 'Unhandled rejection', reason.stack || '');
    return;
  }
  let detail = String(reason);
  try {
    detail = typeof reason === 'string' ? reason : JSON.stringify(reason);
  } catch {
    detail = String(reason);
  }
  showCrash('Unhandled rejection', detail);
};

class RootErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isNetworkFailure(error)) {
      showNetworkNotice();
      return;
    }
    const where = error.stack?.split('\n')[1]?.trim() || 'react';
    showCrash(error.message || 'React render error', [where, error.stack || '', info.componentStack || ''].filter(Boolean).join('\n'));
  }

  render() {
    if (this.state.error && !isNetworkFailure(this.state.error)) return null;
    return this.props.children;
  }
}

if (Capacitor.isNativePlatform() && (!window.location.hash || window.location.hash === '#')) {
  window.location.hash = '/loket-login';
}

if (window.loketDesktop && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations().then((list) => Promise.all(list.map((item) => item.unregister())));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </StrictMode>
);
