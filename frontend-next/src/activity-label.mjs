import { T } from './i18n.mjs';

export function activityLabel(activity = {}) {
  const minutes = Math.max(0, Number(activity.quietMinutes) || 0);
  if (activity.stage === 'approval') return T('等你确认写入', 'Waiting for you to approve the write');
  if (activity.quiet) return activity.stage === 'api'
    ? T(`已 ${minutes} 分钟未收到响应，内部进度不可见，仍在等待`, `No response for ${minutes} min, progress not visible, still waiting`)
    : T(`已 ${minutes} 分钟无新活动，仍在等待`, `No activity for ${minutes} min, still waiting`);
  const recent = minutes > 0 ? T(`${minutes} 分钟前有活动`, `Active ${minutes} min ago`) : T('最近有活动', 'Recently active');
  if (activity.stage === 'api') return T(`等待接口响应${minutes ? ` · 已等待 ${minutes} 分钟` : ''}，内部进度不可见`, `Waiting for API response${minutes ? ` · ${minutes} min so far` : ''}, progress not visible`);
  if (activity.stage === 'api-response') return T(`正在接收响应 · ${recent}`, `Receiving response · ${recent}`);
  if (activity.stage === 'tool') return T(`正在调用工具 · ${recent}`, `Using tools · ${recent}`);
  if (activity.stage === 'retry') return T(`等待重试 · ${recent}`, `Waiting to retry · ${recent}`);
  return recent;
}
