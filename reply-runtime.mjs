import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent, request } from 'undici';

export const activityContext = new AsyncLocalStorage();
export const IDLE_NOTICE_MS = 5 * 60 * 1000;
const replyDispatcher = new Agent({ connect: { timeout: 0 } });

export function markActivity(stage) {
  const activity = activityContext.getStore();
  if (!activity) return;
  activity.lastActivityAt = Date.now();
  activity.stage = stage;
  activity.idleNotified = false;
}

export function activityStatus(activity, now = Date.now()) {
  const quietMinutes = Math.floor((now - activity.lastActivityAt) / 60000);
  return {
    startedAt: activity.startedAt,
    stage: activity.stage,
    quietMinutes,
    quiet: activity.stage !== 'approval' && now - activity.lastActivityAt >= IDLE_NOTICE_MS
  };
}

export function shouldNotifyIdle(activity, now = Date.now()) {
  if (activity.idleNotified || !activityStatus(activity, now).quiet) return false;
  activity.idleNotified = true;
  return true;
}

// 回复和工具请求不设总时长、响应头或响应体超时，仍接受用户的取消信号。
export async function requestText(url, options, stage = 'api') {
  markActivity(stage);
  const { statusCode, body } = await request(url, {
    ...options, dispatcher: replyDispatcher, headersTimeout: 0, bodyTimeout: 0
  });
  const responseStage = stage === 'api' ? 'api-response' : stage;
  markActivity(responseStage);
  const chunks = [];
  for await (const chunk of body) {
    chunks.push(chunk);
    markActivity(responseStage);
  }
  return { status: statusCode, ok: statusCode >= 200 && statusCode < 300, text: Buffer.concat(chunks).toString('utf8') };
}

export function claudeResult(stdout) {
  let result;
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type === 'result') result = event;
    } catch {}
  }
  if (!result) throw new Error('Claude 未返回完整结果；可查看本机 Claude 会话记录');
  if (result.is_error) throw new Error(result.result || result.errors?.join('；') || 'Claude 调用失败');
  return result;
}
