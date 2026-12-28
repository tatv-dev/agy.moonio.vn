import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3847',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3847',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Mermaid ships a single prebundled parser (~690 kB), loaded only for diagrams.
    // Keep the usual 500 kB budget for every other JS chunk below.
    chunkSizeWarningLimit: 720,
    rollupOptions: {
      output: {
        onlyExplicitManualChunks: true,
        manualChunks(id, { getModuleInfo }) {
          // Mermaid embeds js-yaml in a generated module with a version-specific hash.
          if (id.includes('/mermaid/dist/chunks/') && getModuleInfo(id)?.code?.includes('/js-yaml/dist/js-yaml.mjs')) return 'diagram-yaml';
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-runtime';
          if (id.includes('/node_modules/@mermaid-js/parser/')) return 'mermaid-parser';
          if (/\/node_modules\/(d3-[^/]+|dagre-d3-es|roughjs|dompurify|marked)\//.test(id)) return 'diagram-utils';
        },
      },
      plugins: [{
        name: 'chunk-size-budget',
        generateBundle(_, bundle) {
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk' || chunk.name === 'mermaid-parser') continue;
            const kb = Buffer.byteLength(chunk.code) / 1000;
            if (kb > 500 && kb <= 720) this.warn(`${chunk.fileName}: ${kb.toFixed(1)} kB exceeds 500 kB`);
          }
        },
      }],
    },
  },
});
