import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
// Run both suites even if the first fails; preserve an overall nonzero result.
const backend = readdirSync(new URL('./', import.meta.url)).filter(name => name.endsWith('.test.mjs')).sort().map(name => `tests/${name}`);
const results = [
  spawnSync(process.execPath, ['--test', ...backend], { cwd: root, stdio: 'inherit' }),
  spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--prefix', 'frontend-next', 'test'], { cwd: root, stdio: 'inherit' }),
];
for (const result of results) if (result.error) console.error(result.error);
process.exitCode = results.some(result => result.error || result.status !== 0) ? 1 : 0;
