// 设置页和远程打字的网页的构建、开发服务器。候选条（bar.html 那几个文件）不归它管，原样发给客户端。

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** 开发时接口转给正在跑的服务端；它换了端口就设 REMOTE_IME_PORT。 */
const serverPort = Number(process.env.REMOTE_IME_PORT ?? 17321);

export default defineConfig({
  root: import.meta.dirname,
  // 和服务端发出去的地址一样：/web/settings.html
  base: '/web/',
  publicDir: false,
  plugins: [react(), tailwindcss()],
  // tsconfig.json 里的 @/：shadcn 生成的组件互相引用时用它
  resolve: { tsconfigPaths: true },
  build: {
    // 手工跑 build 时放这里；服务端自己构建时另给位置（server/src/net/settings-page.ts）
    outDir: 'dist/manual',
    rolldownOptions: {
      input: ['settings.html', 'typing.html'],
      output: {
        entryFileNames: 'settings/[name]-[hash].js',
        chunkFileNames: 'settings/[name]-[hash].js',
        assetFileNames: 'settings/[name]-[hash][extname]',
      },
    },
    // 服务端的内容安全策略只许加载它自己的文件，不许内联：小文件也单独放，不塞进 data: 地址；
    // 预加载的补丁给老浏览器用，这里用不上
    assetsInlineLimit: 0,
    modulePreload: false,
  },
  server: {
    // 只在本机，和服务端一样；端口固定，被占了就直说，不悄悄换一个
    host: '127.0.0.1',
    port: 17322,
    strictPort: true,
    // 别的网页读不到这里的源码和接口
    cors: false,
    // 不改 Host：服务端看到的 Host 和 Origin 都是 127.0.0.1:17322，同源检查照常通过，别的网页照常被拦
    proxy: { '/api': { target: `http://127.0.0.1:${serverPort}`, changeOrigin: false, ws: true } },
  },
});
