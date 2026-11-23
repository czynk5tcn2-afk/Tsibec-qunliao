import test from 'node:test';
import assert from 'node:assert/strict';
import { supportedEfforts, effectiveEffort } from '../frontend-next/src/model-capabilities.mjs';

test('Claude 档位按型号：5 代和 4.7/4.8 到 max，4.6 没有 xhigh，Opus 4.5 到 high，Sonnet 4.5 不传档位', () => {
  const claude = { type: 'cli-claude', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
  assert.deepEqual(supportedEfforts(claude, 'claude-opus-5-5'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedEfforts(claude, 'claude-haiku-5-5'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedEfforts(claude, 'claude-opus-4-7'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(supportedEfforts(claude, 'claude-sonnet-4-6'), ['low', 'medium', 'high', 'max']);
  assert.equal(effectiveEffort(claude, 'claude-opus-4-6', 'xhigh'), 'high');
  assert.deepEqual(supportedEfforts(claude, 'claude-opus-4-5'), ['low', 'medium', 'high']);
  assert.equal(effectiveEffort(claude, 'claude-sonnet-4-5', 'high'), null);
});
