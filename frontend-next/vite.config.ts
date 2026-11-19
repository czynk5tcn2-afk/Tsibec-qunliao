import {defineConfig} from 'vite';
import tailwindcss from '@tailwindcss/vite';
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
  base:'/', plugins:[tailwindcss(), {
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
  build:{outDir:'../public-next',emptyOutDir:true},
  server:{host:'127.0.0.1',port:5173,strictPort:true,proxy:{'/api':proxy(),'/avatars':proxy()}},
});
