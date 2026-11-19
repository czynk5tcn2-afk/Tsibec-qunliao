import { spawnCli as spawn, killProcessTree, IS_WIN } from './platform.mjs';
import { createInterface } from 'node:readline';

// Only initialization and model/list: no threads, turns, login or config mutations.
export function listCodexModels(bin, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['app-server', '-c', 'features.plugin_discovery_prefetch=false'], {
      env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    let settled = false, nextId = 2, expectedId = 1, pages = 0;
    const models = [], modelEfforts = {}, cursors = new Set();
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      // Windows 上 npm 装的 codex 是 node 再起真正的程序，只杀外层会留下 app-server，整棵结束。
      if (IS_WIN) { killProcessTree(child.pid); return void (error ? reject(error) : resolve({ models, modelEfforts })); }
      child.kill('SIGTERM');
      const killTimer = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 1000);
      killTimer.unref();
      child.once('exit', () => clearTimeout(killTimer));
      error ? reject(error) : resolve({ models, modelEfforts });
    };
    const timer = setTimeout(() => finish(new Error('Codex 模型目录读取超时，原列表未更改')), 15000);
    const send = message => { if (!settled) child.stdin.write(JSON.stringify(message) + '\n'); };
    const page = cursor => {
      expectedId = nextId++;
      send({ id: expectedId, method: 'model/list', params: { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) } });
    };
    child.stderr.on('data', () => {}); // Drain; raw CLI diagnostics may include local configuration.
    child.on('error', () => finish(new Error('无法启动 Codex 模型目录查询')));
    child.stdin.on('error', () => finish(new Error('Codex 模型目录连接中断')));
    child.on('exit', () => { if (!settled) finish(new Error('Codex 提前退出，未取得完整模型目录')); });
    lines.on('line', line => {
      if (settled) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== expectedId) return;
      if (message.error) return finish(new Error('Codex 拒绝模型目录查询，请检查 CLI 登录及本机配置；原列表未更改'));
      if (!message.result) return;
      if (expectedId === 1) {
        send({ method: 'initialized', params: {} });
        page();
        return;
      }
      const { data, nextCursor } = message.result;
      if (!Array.isArray(data)) return finish(new Error('Codex 返回的模型目录格式无效'));
      for (const row of data.filter(row => row.hidden !== true)) {
        const id = row.model || row.id;
        models.push(id);
        const levels = row.supportedReasoningEfforts || row.supported_reasoning_levels;
        if (Array.isArray(levels)) modelEfforts[id] = levels.map(level => typeof level === 'string' ? level : level.reasoningEffort || level.effort).filter(Boolean);
      }
      if (!nextCursor) return finish();
      if (++pages >= 20 || cursors.has(nextCursor)) return finish(new Error('Codex 模型目录分页异常，原列表未更改'));
      cursors.add(nextCursor);
      page(nextCursor);
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'multi_ai_group', title: '多 AI 群聊模型目录', version: '1.0.0' } } });
  });
}
