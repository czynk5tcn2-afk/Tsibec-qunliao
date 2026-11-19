import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const serverFn = name => source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'))[0];
const mimeDecl = source.match(/^const STATIC_MIME_TYPES = \{[^]*?^};/m)[0];

function response() {
  return {
    headersSent: false, writableEnded: false, destroyed: false, status: null, headers: null, body: null,
    writeHead(status, headers = {}) { assert.equal(this.headersSent, false); this.headersSent = true; this.status = status; this.headers = headers; },
    end(body) { this.body = body; this.writableEnded = true; },
    destroy() { this.destroyed = true; }
  };
}

test('static file handler rejects traversal/symlink/dotfiles/bad-encoding and reads before headers', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-ai-static-'));
  try {
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'app.js'), 'console.log(1);');
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
    fs.symlinkSync(os.tmpdir(), path.join(root, 'assets', 'outside'));

    async function request(relPath, filesystem = fs) {
      const res = response();
      const c = vm.createContext({ res, path, fs: filesystem, publicPayload: x => x });
      vm.runInContext(mimeDecl + '\n' + serverFn('sendJson') + '\n' + serverFn('serveStaticFile'), c);
      let handled = false;
      try {
        handled = c.serveStaticFile(res, root, relPath);
      } catch (err) {
        c.sendJson(res, 500, { error: err.message });
        handled = true;
      }
      return { handled, res };
    }

    assert.equal((await request('assets')).handled, false);
    assert.equal((await request('../missing')).handled, false);
    assert.equal((await request('.env')).handled, false);
    assert.equal((await request('assets/outside')).handled, false);

    const malformed = await request('%ZZ');
    assert.equal(malformed.handled, true);
    assert.equal(malformed.res.status, 400);

    const ok = await request('assets/app.js');
    assert.equal(ok.handled, true);
    assert.equal(ok.res.status, 200);
    assert.match(ok.res.headers['Content-Type'], /javascript/);
    assert.equal(String(ok.res.body), 'console.log(1);');

    const bad = await request('assets/app.js', { ...fs, readFileSync() { throw Error('disk read failed'); } });
    assert.equal(bad.res.status, 500);
    assert.equal(bad.res.headersSent, true);
    assert.match(bad.res.body, /disk read failed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('JSON error response never throws ERR_HTTP_HEADERS_SENT after a response started', () => {
  const res = response();
  res.writeHead(200);
  const c = vm.createContext({ res, publicPayload: x => x });
  vm.runInContext(serverFn('sendJson'), c);
  assert.doesNotThrow(() => c.sendJson(res, 500, { error: 'late' }));
  assert.equal(res.destroyed, true);
});
