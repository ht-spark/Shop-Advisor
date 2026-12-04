import { defineConfig } from 'vite';
import { piServer } from './piServer';

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __SHOP_ADVISOR_CLEAN__: mode === 'clean' },
  plugins: [piServer()],
  optimizeDeps: { include: ['xlsx'] },
  server: {
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.shop-advisor/**'] },
  },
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
