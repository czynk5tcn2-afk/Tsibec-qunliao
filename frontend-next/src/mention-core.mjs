export const mentionHandle = a => '@' + String(typeof a === 'string' ? a : a.handle).replace(/^@/, '');
// ASCII word boundaries exclude emails and partial instance names, while allowing 请@Claude你好.
export function mentionTokens(text, agents) {
  const list = agents.flatMap(agent => [...new Set([agent.handle, agent.id].filter(Boolean))]
    .map(handle => ({ agent, value: mentionHandle(handle) }))).sort((a, b) => b.value.length - a.value.length);
  const lower = text.toLowerCase(), result = [];
  const reserved = agents.flatMap(agent => agent.reservedHandles || []).map(mentionHandle).sort((a, b) => b.length - a.length);
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@' || (i && /[a-zA-Z0-9_@]/.test(text[i - 1]))) continue;
    // A retired full name must never fall back to a shorter living member.
    const retired = reserved.find(value => lower.startsWith(value.toLowerCase(), i) && !/[a-zA-Z0-9_-]/.test(text[i + value.length] || ''));
    const match = list.find(({ value }) => lower.startsWith(value.toLowerCase(), i)
      && !/[a-zA-Z0-9_-]/.test(text[i + value.length] || ''));
    if (retired && (!match || retired.length >= match.value.length)) { i += retired.length - 1; continue; }
    if (match) {
      const end = i + match.value.length;
      result.push({ start: i, end, agent: match.agent });
      i = end - 1;
    }
  }
  return result;
}
export function unresolvedMentions(text, agents) {
  const known = new Set(mentionTokens(text, agents).map(token => token.start));
  const result = [];
  const re = /@[a-zA-Z0-9_\p{Script=Han}-]+/gu;
  for (const match of text.matchAll(re)) {
    if ((match.index && /[a-zA-Z0-9_@]/.test(text[match.index - 1])) || known.has(match.index)) continue;
    result.push(match[0]);
  }
  return [...new Set(result)];
}
export function atomicRange(text, agents, start, end) {
  for (const t of mentionTokens(text,agents)) {
    if ((start<t.end && end>t.start) || (start===end && start>t.start && start<t.end)) {
      start=Math.min(start,t.start); end=Math.max(end,t.end);
    }
  }
  return {start,end};
}
