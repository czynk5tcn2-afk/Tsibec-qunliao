export function defaultGroupName(groups = []) {
  const names = new Set(groups.map(group => group.name));
  let n = groups.length + 1;
  while (names.has(`新策划群 ${n}`)) n += 1;
  return `新策划群 ${n}`;
}
export function createGroupFlow() {
  let pending = null;
  return { create({ groups, request, activate, busy = (_value) => {} }) {
    if (pending) return pending;
    busy(true);
    pending = Promise.resolve().then(() => request(defaultGroupName(groups)))
      .then(result => { activate(result); return result; })
      .finally(() => { pending = null; busy(false); });
    return pending;
  } };
}
