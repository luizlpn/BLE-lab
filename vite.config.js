import { defineConfig } from 'vite';

// base relativo ('./') => os assets gerados usam caminhos relativos.
// Isso faz o mesmo build funcionar tanto na WebView do Capacitor
// (servida a partir da raiz) quanto hospedado em qualquer subpasta
// (GitHub Pages, etc.) para a versão web no Bluefy.
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: true,
  },
  server: {
    host: true,
    port: 5173,
  },
});
