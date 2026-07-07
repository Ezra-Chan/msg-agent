import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Electron 渲染进程的 Vite 配置。
// - root 指向 app/renderer；入口是并存的 index.react.html(迁移期不动旧 index.html)
// - base:'./' 关键：生产 file:// 加载必须用相对路径，否则 /assets/* 404
// - 产物出到 app/renderer/dist，main.js 生产模式 loadFile 它
export default defineConfig({
  root: path.join(__dirname, 'app/renderer'),
  base: './',
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: {
    outDir: path.join(__dirname, 'app/renderer/dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: path.join(__dirname, 'app/renderer/index.react.html'),
    },
  },
});
