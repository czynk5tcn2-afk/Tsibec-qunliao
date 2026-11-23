import {defineConfig} from 'vite';
import tailwindcss from '@tailwindcss/vite';
const demoOnly = process.env.DEMO_ONLY === '1';
// Validate the browser-facing boundary BEFORE rewriting the local development
// proxy's Host/Origin. Otherwise a hostile page could bypass server validation.
const localHosts = new Set(['127.0.0.1:5173', 'localhost:5173']);
const localPeers = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const proxy = () => ({
  target: 'http://127.0.0.1:3210', changeOrigin: true,
  configure(p: any) {
    p.on('proxyReq', (out: any, req: any) => {
      if (req.headers.origin !== undefined) out.setHeader('Origin', 'http://127.0.0.1:3210');
    });
  },
});
export default defineConfig({
  base:'/', define:{__DEMO_ONLY__:JSON.stringify(demoOnly)}, plugins:[tailwindcss(), {
    // 在线演示站：<html> 打上 data-demo-only（主题读演示存档），并且不让搜索引擎收录
    name: 'demo-only-html',
    transformIndexHtml: (html: string) => demoOnly
      ? html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-demo-only="1">').replace('<title>', '<meta name="robots" content="noindex, nofollow"/><title>')
      : html,
  }, {
    name: 'local-api-boundary',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (!/^\/(api|avatars)(\/|$)/.test(pathname)) return next();
        const host = req.headers.host || '';
        const origin = req.headers.origin;
        const isSafeMethod = req.method === 'GET' || req.method === 'HEAD';
        const validMutation = isSafeMethod || (
          (origin === undefined ? localPeers.has(req.socket.remoteAddress || '') : origin === `http://${host}`) &&
          (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() === 'application/json'
        );
        if (!localHosts.has(host) || !validMutation) {
          res.statusCode = 403; res.end('Forbidden'); return;
        }
        next();
      });
    },
  }],
  // 手机页 mobile.html 只进本机版，不进在线演示站
  build:{outDir:'../public-next',emptyOutDir:true,rollupOptions:{input: demoOnly ? {main:'index.html'} : {main:'index.html', mobile:'mobile.html'}}},
  server:{host:'127.0.0.1',port:5173,strictPort:true,proxy:{'/api':proxy(),'/avatars':proxy()}},
});
