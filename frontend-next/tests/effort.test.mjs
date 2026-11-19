import test from 'node:test';
import assert from 'node:assert/strict';
import { effortKey, resolveEffort, buildModelEffortOverrides } from '../src/effort-core.mjs';
const a = { id: 'cli', models: ['a', 'b'], defaultModel: 'a', efforts: ['low', 'medium', 'high', 'ultra'] };
const b = { id: 'api', models: ['a', 'saved'], defaultModel: 'a', efforts: ['low', 'medium', 'high'] };
test('preferences isolate channels and models and survive serialization', () => {
  const prefs = JSON.parse(JSON.stringify({ [effortKey('cli', 'a')]: 'ultra', [effortKey('cli', 'b')]: 'low', [effortKey('api', 'a')]: 'medium' }));
  assert.equal(resolveEffort(a, 'a', prefs), 'ultra');
  assert.equal(resolveEffort(a, 'b', prefs), 'low');
  assert.equal(resolveEffort(b, 'a', prefs), 'medium');
});
test('legacy defaults migrate without overwriting unsupported preferences', () => {
  const prefs = { [effortKey('api', 'a')]: 'ultra' };
  assert.equal(resolveEffort(b, 'a', prefs), 'high');
  assert.equal(resolveEffort({ ...b, efforts: a.efforts }, 'a', prefs), 'ultra');
  assert.equal(resolveEffort(a, 'new', {}, 'medium'), 'medium');
  assert.equal(resolveEffort(a, 'new', {}, 'invalid'), 'high');
});
test('send resolves every member against its own current model', () => {
  const prefs = { [effortKey('cli', 'b')]: 'low', [effortKey('api', 'saved')]: 'medium' };
  const result = buildModelEffortOverrides([a, b], 'cli', 'b', prefs, 'high', (key, fallback) => key === 'pick:api' ? 'saved' : fallback);
  assert.deepEqual(result, { modelOverrides: { cli: 'b', api: 'saved' }, effortOverrides: { cli: 'low', api: 'medium' } });
});
test('API channels expose only the levels their endpoint accepts', async () => {
  const { supportedEfforts, effectiveEffort } = await import('../src/model-capabilities.mjs');
  const openai = { type: 'custom-api', baseUrl: 'https://api.openai.com/v1' };
  const other = { type: 'custom-api', baseUrl: 'https://api.deepseek.com/v1' };
  assert.deepEqual(supportedEfforts(openai, 'gpt-6-astra'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(effectiveEffort(openai, 'gpt-6-astra', 'ultra'), 'max');
  assert.equal(effectiveEffort(openai, 'gpt-5.2', 'max'), 'xhigh');
  assert.equal(effectiveEffort(openai, 'gpt-5.1', 'xhigh'), 'high');
  assert.equal(effectiveEffort(other, 'deepseek-reasoner', 'xhigh'), 'high');
  assert.equal(effectiveEffort(other, 'deepseek-chat', 'high'), null);
});
