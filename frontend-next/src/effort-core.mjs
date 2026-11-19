import { effectiveEffort } from './model-capabilities.mjs';
import { selectModel } from './model-catalog.mjs';

export const effortKey = (channel, model) => JSON.stringify([channel, model]);

// Keep the original preference when a channel temporarily supports fewer levels.
export function resolveEffort(agent, model, preferences, legacy = 'high') {
  const valid = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const wanted = preferences?.[effortKey(agent?.id, model)] ?? legacy;
  return effectiveEffort(agent, model, valid.includes(wanted) ? wanted : 'high');
}

export function buildModelEffortOverrides(agents, activeId, activeModel, preferences, legacy, read) {
  const modelOverrides = {};
  const effortOverrides = {};
  for (const agent of agents) {
    const model = selectModel(agent, agent.id === activeId ? activeModel : read('pick:' + agent.id, agent.defaultModel || agent.models?.[0] || ''));
    modelOverrides[agent.id] = model;
    effortOverrides[agent.id] = resolveEffort(agent, model, preferences, legacy);
  }
  return { modelOverrides, effortOverrides };
}
