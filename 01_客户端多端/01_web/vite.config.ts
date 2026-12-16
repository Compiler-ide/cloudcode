import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// NAS / 网络映射盘（Z:）下 process.cwd() 可能被解析成 UNC 路径，Vite 会错误拼接；
// 显式使用本配置文件所在目录作为 root，保证本地构建与 dev server 都稳定。
const projectRoot = fileURLToPath(new URL('.', import.meta.url));

// 本地预览：Vite 5173 + FastAPI 8000（代理 /api 与 /ws）
// 构建后：dist/ 由 FastAPI 单端口托管（http://localhost:8000）
export default defineConfig({
  root: projectRoot,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8000', changeOrigin: true },
      '/ws': { target: 'ws://127.0.0.1:8000', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 5000,
  },
});
