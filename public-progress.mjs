// Only public assistant text is accepted. Never inspect reasoning, tool results or stderr.
export function createPublicProgress(type, publish) {
  let pending = '';
  let agyText = '';
  let agyKey = '';
  let serial = 0;
  const consume = line => {
    let e;
    try { e = JSON.parse(line); } catch { return; }
    if (type === 'codex' && e.type === 'item.completed') {
      const i = e.item;
      if (i?.type === 'agent_message' && (!i.channel || ['commentary', 'final'].includes(i.channel)) && typeof i.text === 'string')
        publish(String(i.id || `codex-${++serial}`), i.text);
    }
    if (type === 'claude' && e.type === 'assistant' && !e.parent_tool_use_id) {
      const m = e.message;
      if (m?.role !== 'assistant' || !Array.isArray(m.content)) return;
      const text = m.content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n\n');
      if (text) publish(String(m.id || e.uuid || `claude-${++serial}`), text);
    }
    if (type === 'agy' && e.step_update?.step_type === 'agent_response') {
      const s = e.step_update;
      const key = String(s.step_id ?? s.step_index ?? 'agy-response');
      if (key !== agyKey) { agyText = ''; agyKey = key; }
      if (typeof s.text_delta === 'string') agyText += s.text_delta;
      if (agyText) publish(key, agyText);
    }
  };
  return {
    write(chunk) {
      pending += chunk;
      let n;
      while ((n = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, n); pending = pending.slice(n + 1); consume(line);
      }
    },
    end() { if (pending) consume(pending); pending = ''; }
  };
}

// Result messages often repeat the last streamed public text. Keep only earlier notes.
export function earlierPublicProgress(entries, finalText) {
  const final = String(finalText || '').trim();
  return entries.flatMap(entry => {
    const text = entry.text.trim();
    if (!text || (final && (text === final || final.includes(text)))) return [];
    if (final && text.endsWith(final)) {
      const prefix = text.slice(0, -final.length).trim();
      return prefix ? [{ ...entry, text: prefix }] : [];
    }
    return [entry];
  });
}
