// agy emits TSV in current versions and aligned text in older versions.
// Only parse catalog rows, never diagnostic text or a bare model-looking token.
const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max|ultra)$/i;
const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

function catalogRows(output) {
  const rows = [];
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
    const match = clean.match(/^([a-z0-9][a-z0-9.-]*)(?:\t+| {2,})(\S.*)$/i);
    if (!match || !match[1].includes('-')) continue;
    const effort = (match[1].match(EFFORT_SUFFIX)?.[1] || '').toLowerCase();
    rows.push({ id: match[1].replace(EFFORT_SUFFIX, ''), effort });
  }
  return rows;
}

export function parseAgyModels(output) {
  return [...new Set(catalogRows(output).map(r => r.id).filter(Boolean))];
}

// 每个型号 agy 实际提供的档位（如 gemini-4-hydrogen-xhigh → hydrogen 有 xhigh）。
// 不带档位后缀的型号（如 Orchestrator）不写，界面按通道默认档位处理。
export function parseAgyModelEfforts(output) {
  const byModel = {};
  for (const { id, effort } of catalogRows(output)) {
    if (!id || !effort) continue;
    (byModel[id] ||= new Set()).add(effort);
  }
  return Object.fromEntries(Object.entries(byModel).map(([id, set]) => [id, EFFORT_ORDER.filter(e => set.has(e))]));
}
