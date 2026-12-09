import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createAccountPlugin } from './server/createAccountPlugin';

function stylesheetWithoutCrossorigin(): Plugin {
  return {
    name: 'stylesheet-without-crossorigin',
    apply: 'build',
    transformIndexHtml(html) {
      return html
        .replace(/<link rel="stylesheet" crossorigin href=/g, '<link rel="stylesheet" href=')
        .replace(/<link rel="modulepreload" crossorigin href=/g, '<link rel="modulepreload" href=')
        .replace(/<script type="module" crossorigin src=/g, '<script type="module" src=');
    },
  };
}

function spaFallback(): Plugin {
  return {
    name: 'spa-fallback-404',
    apply: 'build',
    closeBundle() {
      const dist = resolve(process.cwd(), 'dist');
      copyFileSync(resolve(dist, 'index.html'), resolve(dist, '404.html'));
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), createAccountPlugin(), stylesheetWithoutCrossorigin(), spaFallback()],
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  server: {
    host: '::',
    port: 5173,
    strictPort: true,
    open: false,
    watch: {
      ignored: ['**/server/data/**', '**/*.tmp'],
    },
  },
});
