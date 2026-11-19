// Durable in-flight tool transcript. Recovery only supplies context; it NEVER
// retries a tool or advances a member's public-message cursor.
export function recoverApiTurn(agentState, group, agentId) {
  const pending = agentState.pendingApiTurn;
  if (!pending || pending.agentId !== agentId) return false;
  const messages = structuredClone(pending.messages || []);
  const answered = new Set(messages.filter(m => m.role === 'tool').map(m => m.tool_call_id));
  const receipts = (group.messages || []).flatMap(m => m.meta?.notionWrites || []).filter(r => r.agentId === agentId && r.apiTurnId === pending.id);
  for (const message of [...messages]) {
    for (const call of message.tool_calls || []) {
      if (answered.has(call.id)) continue;
      const records = receipts.filter(r => r.toolCallId === call.id);
      const content = records.length ? records.map(r => {
        const target = `${r.title || ''} ${r.url || r.pageId || ''}`;
        return r.notSent ? `操作未发送：${target}。${r.undoNote || ''}`
          : r.uncertain ? `操作结果未确认：${target}。先读取核对，不要重复提交。${r.undoNote || ''}`
          : r.unchanged ? `操作已返回，页面未改变：${target}。`
          : `已完成操作：${r.label || r.kind} ${target}。不要重复执行；继续前可读取核对。`;
      }).join('\n') : call.id === pending.activeToolCallId
        ? '进程中断，此工具可能已执行但结果未确认。必须先读取核对，不要直接重复写入。'
        : '进程中断，此工具尚未执行。';
      messages.push({ role: 'tool', tool_call_id: call.id, content });
      answered.add(call.id);
    }
  }
  messages.push({ role: 'assistant', content: '上次回答因进程中断未完成。以上持久化工具结果是恢复记录，优先于原始写入要求：已完成操作不要重复执行，未确认操作先读取核对。' });
  (agentState.apiHistory ||= []).push(...messages);
  agentState.notionPrefetched = [...new Set([...(agentState.notionPrefetched || []), ...(pending.prefetchedIds || [])])];
  agentState.sessionId ||= pending.sessionId;
  delete agentState.pendingApiTurn;
  return true;
}
