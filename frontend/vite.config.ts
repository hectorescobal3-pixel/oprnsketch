import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Permite o inline script preamble do React Fast Refresh apenas no servidor vite dev,
 * preservando a CSP estrita de producao sem 'unsafe-inline' em frontend/dist/index.html.
 */
function devFastRefreshCspPlugin(): Plugin {
  return {
    name: 'opensketch-dev-csp',
    transformIndexHtml(html, ctx) {
      if (!ctx.server) return html;
      return html
        .replace(
          "script-src 'self' blob:",
          "script-src 'self' 'unsafe-inline' blob:"
        )
        .replace(
          'https://assets.pagseguro.com.br;"',
          'https://assets.pagseguro.com.br http://localhost:3001 http://127.0.0.1:3001 ws://localhost:*;"'
        );
    },
  };
}

export default defineConfig({
  plugins: [react(), devFastRefreshCspPlugin()],
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/firebase')) return 'vendor-firebase';
          if (id.includes('node_modules/react')) return 'vendor-react';
        },
      },
    },
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
    strictPort: true,
    allowedHosts: true,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    },
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
      },
    },
  },
});
