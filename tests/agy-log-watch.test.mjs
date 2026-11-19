import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agyFatalError, watchAgyLog } from '../agy-log-watch.mjs';

const FATAL = 'E1116 12:49:22.077715     907 errorreport.go:307] agent executor error: generating and executing: INVALID_ARGUMENT (code 400): Request contains an invalid argument.';

function fakeLogDir(pid, extra = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-log-'));
  const file = path.join(dir, 'cli-20261116_124847.log');
  fs.writeFileSync(file, `I1116 12:48:47.956321      36 server.go:2543] Starting language server process with pid ${pid}\n${extra}`);
  return { dir, file };
}

test('agy fatal executor line is recognised, ordinary errors are not', () => {
  assert.equal(agyFatalError(FATAL), 'generating and executing: INVALID_ARGUMENT (code 400): Request contains an invalid argument.');
  assert.equal(agyFatalError('E1116 12:48:47.958333      46 errorreport.go:307] Failed to poll ListExperiments: error getting token source'), null);
});

test('fatal line in this pid\'s log fails the run after the grace period', async () => {
  const { dir, file } = fakeLogDir(4242);
  let got = null;
  const w = watchAgyLog({ pid: 4242, logDir: dir, onFatal: m => { got = m; }, intervalMs: 10, graceMs: 50 });
  await delay(40);
  assert.equal(got, null);
  fs.appendFileSync(file, FATAL + '\n');
  await delay(200);
  w.stop();
  assert.match(got, /INVALID_ARGUMENT \(code 400\)/);
});

test('another process\'s log is ignored', async () => {
  const { dir } = fakeLogDir(1111, FATAL + '\n');
  let got = null;
  const w = watchAgyLog({ pid: 4242, logDir: dir, onFatal: m => { got = m; }, intervalMs: 10, graceMs: 10 });
  await delay(100);
  w.stop();
  assert.equal(got, null);
});

test('new output after the error means agy recovered, so nothing is failed', async () => {
  const { dir } = fakeLogDir(4242, FATAL + '\n');
  let got = null;
  const w = watchAgyLog({ pid: 4242, logDir: dir, onFatal: m => { got = m; }, intervalMs: 10, graceMs: 120 });
  await delay(50);
  w.noteOutput();
  await delay(200);
  w.stop();
  assert.equal(got, null);
});
