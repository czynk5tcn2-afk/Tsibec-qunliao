export function modelIds(value) {
  const values = Array.isArray(value) ? value : String(value || '').split(/[,，\n]/);
  return [...new Set(values.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))];
}

// Apply only the user's edits since their snapshot, preserving newer catalog additions.
export function mergeModelEdits(current, baseline, edited) {
  const before = new Set(modelIds(baseline));
  const after = new Set(modelIds(edited));
  const removed = new Set([...before].filter(id => !after.has(id)));
  return modelIds([...modelIds(current).filter(id => !removed.has(id)), ...[...after].filter(id => !before.has(id))]);
}

export function applyModelCatalog(agents, catalog) {
  return (agents || []).map(agent => agent.id === catalog.agentId || agent.baseAgentId === catalog.agentId
    ? { ...agent, models: modelIds(catalog.models), defaultModel: selectModel({ ...agent, models: catalog.models }, agent.defaultModel), modelEfforts: catalog.modelEfforts || agent.modelEfforts, modelDiscovery: catalog.discovery }
    : agent);
}

export function selectModel(agent, wanted) {
  const models = modelIds(agent?.models);
  return models.includes(wanted) ? wanted : models.includes(agent?.defaultModel) ? agent.defaultModel : models[0] || '';
}

// User removals survive bootstrap and discovery; explicitly adding a model restores it.
export function editModelList(agent, models) {
  const next = modelIds(models);
  if (!next.length) throw new Error('每个通道至少保留一个模型');
  const hidden = new Set(modelIds(agent.excludedModels));
  for (const id of modelIds(agent.models)) if (!next.includes(id)) hidden.add(id);
  for (const id of next) hidden.delete(id);
  agent.excludedModels = [...hidden];
  agent.models = next;
  agent.defaultModel = selectModel(agent, agent.defaultModel);
}

export function mergeDiscoveredModels(agent, discovered) {
  const hidden = new Set(modelIds(agent.excludedModels));
  return modelIds([...modelIds(agent.models), ...modelIds(discovered)]).filter(id => !hidden.has(id));
}
