export function activityLabel(activity = {}) {
  const minutes = Math.max(0, Number(activity.quietMinutes) || 0);
  if (activity.stage === 'approval') return '等你确认写入';
  if (activity.quiet) return activity.stage === 'api'
    ? `已 ${minutes} 分钟未收到响应，内部进度不可见，仍在等待`
    : `已 ${minutes} 分钟无新活动，仍在等待`;
  const recent = minutes > 0 ? `${minutes} 分钟前有活动` : '最近有活动';
  if (activity.stage === 'api') return `等待接口响应${minutes ? ` · 已等待 ${minutes} 分钟` : ''}，内部进度不可见`;
  if (activity.stage === 'api-response') return `正在接收响应 · ${recent}`;
  if (activity.stage === 'tool') return `正在调用工具 · ${recent}`;
  if (activity.stage === 'retry') return `等待重试 · ${recent}`;
  return recent;
}
