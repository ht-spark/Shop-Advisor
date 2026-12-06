import { defineConfig } from 'vite';
import { piServer } from './server/piServer';

const localPreview = { host: '127.0.0.1', port: 4178, strictPort: true };

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __SHOP_ADVISOR_CLEAN__: mode === 'clean' },
  plugins: [piServer()],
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
