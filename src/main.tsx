import { Capacitor } from '@capacitor/core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if (Capacitor.isNativePlatform() && (!window.location.hash || window.location.hash === '#')) {
  window.location.hash = '/loket-login';
}

if (window.loketDesktop && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations().then((list) => Promise.all(list.map((item) => item.unregister())));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
