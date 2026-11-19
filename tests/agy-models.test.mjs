import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAgyModels } from '../agy-models.mjs';
import { refreshAgentModels } from '../model-refresh.mjs';

test('agy current TSV output groups effort variants without losing new models', () => {
  const output = 'gemini-4-argon-medium\tGemini 4 Argon (Medium)\n'
    + 'gemini-4-argon-high\tGemini 4 Argon (High)\n'
    + 'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\n'
    + 'gemini-pro-orchestrator-g1-pro\tOrchestrator (Argon)\n'
    + 'claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n'
    + 'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n';
  assert.deepEqual(parseAgyModels(output), ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-pro-orchestrator-g1-pro', 'claude-opus-5-5', 'gpt-oss-120b']);
});

test('agy legacy aligned output and ANSI CRLF remain supported', () => {
  assert.deepEqual(parseAgyModels('\x1b[32mgemini-4-argon-high\x1b[0m  Gemini 4 Argon\r\nclaude-opus-5-5-low    Claude Opus\r\n'), ['gemini-4-argon', 'claude-opus-5-5']);
});

test('agy diagnostics and empty catalogs never become model rows', () => {
  assert.deepEqual(parseAgyModels('Fetching available models...\nERROR: not logged in\nMODEL  DISPLAY NAME\ngemini-4-argon\n'), []);
});

test('empty agy discovery rejects without mutating the saved list', { skip: process.platform === 'win32' && 'Windows 没有 /usr/bin/true' }, async () => {
  const agent = { type: 'cli-gemini', models: ['kept-model'] };
  await assert.rejects(refreshAgentModels({ agent, agyPath: '/usr/bin/true', childEnv: {} }), /未返回有效模型/);
  assert.deepEqual(agent.models, ['kept-model']);
});
