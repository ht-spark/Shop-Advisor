import { defineConfig } from 'vite';
import { readFile } from 'node:fs/promises';
import { piServer } from './server/piServer';
import { releaseGuide } from './desktop/releaseGuide.mjs';

const localPreview = { host: '127.0.0.1', port: 4178, strictPort: true };

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __SHOP_ADVISOR_CLEAN__: mode === 'clean' },
  plugins: [piServer(), mode === 'clean' && {
    name: 'shop-advisor-release-guide',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('/docs/小店参谋使用说明.md?raw')) return;
      const markdown = await readFile(id.slice(0, -'?raw'.length), 'utf8');
      return `export default ${JSON.stringify(releaseGuide(markdown))};`;
    },
  }],
  optimizeDeps: { include: ['xlsx'] },
  server: {
    ...localPreview,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.shop-advisor/**'] },
  },
  preview: localPreview,
  build: {
    license: { fileName: 'THIRD-PARTY-NOTICES.txt' },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/zrender/')) return 'chart-renderer';
          if (id.includes('/node_modules/echarts/')) return 'charts';
          if (id.includes('/node_modules/xlsx/')) return 'order-workbook';
        },
      },
    },
  },
}));
