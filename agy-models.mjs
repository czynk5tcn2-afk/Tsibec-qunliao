// agy emits TSV in current versions and aligned text in older versions.
// Only parse catalog rows, never diagnostic text or a bare model-looking token.
export function parseAgyModels(output) {
  const models = [];
  for (const line of String(output ?? '').split(/\r?\n/)) {
    const clean = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
    const match = clean.match(/^([a-z0-9][a-z0-9.-]*)(?:\t+| {2,})(\S.*)$/i);
    if (!match || !match[1].includes('-')) continue;
    const id = match[1].replace(/-(low|medium|high|xhigh|max|ultra)$/i, '');
    if (id && !models.includes(id)) models.push(id);
  }
  return models;
}
