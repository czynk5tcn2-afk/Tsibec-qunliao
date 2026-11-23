import { parseAgyModels, parseAgyModelEfforts } from './agy-models.mjs';
import { listCodexModels } from './codex-models.mjs';
import fs from 'node:fs/promises';
import { execFileCli as execFile } from './platform.mjs';

// Discovery never changes settings; cache/reference limitations are reported explicitly.
export async function refreshAgentModels({ agent, baseUrl, apiKey, codexCachePath, codexPath, cli, agyPath, childEnv }) {
  let models = [], modelEfforts, source, sourceUpdatedAt, sourceUrl, cacheUpdatedAt, cacheClientVersion;
  if (agent.type === 'custom-api') {
    source = 'API /models（实时）';
    const base = String(baseUrl ?? agent.baseUrl ?? '').trim().replace(/\/+$/, '');
    const key = String(apiKey ?? agent.apiKey ?? '').trim();
    if (!base || !key) throw Error('请填写接口地址和 API 密钥');
    let url;
    try { url = new URL(base.replace(/\/chat\/completions$/, '') + '/models'); } catch { throw Error('接口地址无效'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('接口地址无效');
    let response, data;
    const signal = AbortSignal.timeout(8000);
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal, redirect: 'error' });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      data = await response.json();
    } catch (e) {
      if (signal.aborted) throw Error('模型接口请求超时');
      if (response && !response.ok) throw Error(`模型接口返回 HTTP ${response.status}`);
      throw Error(response ? '模型接口返回的不是有效 JSON' : '模型请求失败，请检查地址、网络或重定向');
    }
    const rows = Array.isArray(data) ? data : data?.data ?? data?.models;
    if (!Array.isArray(rows)) throw Error('模型接口返回格式无效');
    models = rows.map(m => typeof m === 'string' ? m : m?.id || m?.name);
    if (models.some(m => typeof m !== 'string' || !m.trim())) throw Error('模型接口包含无效模型条目');
  } else if (agent.type === 'cli-codex') {
    source = 'Codex CLI model/list（可能使用缓存或内置目录，未验证调用权限）';
    if (cli?.error) throw Error(cli.error);
    ({ models, modelEfforts } = await listCodexModels(codexPath, childEnv));
    // Cache metadata is reported separately; it is not proof of a live account fetch.
    try {
      const raw = JSON.parse(await fs.readFile(codexCachePath, 'utf8'));
      cacheUpdatedAt = raw.fetched_at || (await fs.stat(codexCachePath)).mtime.toISOString();
      cacheClientVersion = raw.client_version;
    } catch { /* A bundled catalog can be returned with no local cache. */ }
  } else if (agent.type === 'cli-claude') {
    source = 'Claude 官方模型目录（在线，未验证 CLI 账户权限）';
    sourceUrl = 'https://platform.claude.com/docs/en/models/overview';
    const signal = AbortSignal.timeout(10000);
    let response;
    try {
      response = await fetch(sourceUrl + '.md', { signal, redirect: 'error' });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const raw = await response.text();
      if (raw.length > 2 * 1024 * 1024) throw Error('目录过大');
      // Read only the official Claude API ID table row, not examples or partner IDs.
      const rows = raw.split('\n').filter(line => /^\|\s*Claude API ID\s*\|/i.test(line));
      models = rows.flatMap(line => [...line.matchAll(/`(claude-[a-z0-9]+(?:-[a-z0-9]+)*)`/g)].map(match => match[1]));
      const updated = response.headers.get('last-modified');
      if (updated && Number.isFinite(Date.parse(updated))) sourceUpdatedAt = new Date(updated).toISOString();
    } catch {
      throw Error(signal.aborted ? 'Claude 官方目录请求超时，原列表未更改' : response && !response.ok ? `Claude 官方目录返回 HTTP ${response.status}，原列表未更改` : '无法读取 Claude 官方模型目录，原列表未更改');
    }
  } else if (agent.type === 'cli-gemini') {
    source = 'Gemini agy models（实时 CLI）';
    const output = await new Promise((resolve, reject) => {
      execFile(agyPath, ['models'], { env: childEnv, timeout: 15000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
        if (error) reject(Error(error.killed ? 'agy models 执行超时' : 'agy models 执行失败，请检查 CLI 安装和登录状态'));
        else resolve(stdout);
      });
    });
    models = parseAgyModels(output);
    modelEfforts = parseAgyModelEfforts(output);
  } else throw Error('此通道不支持模型发现');
  models = [...new Set(models.filter(m => typeof m === 'string' && m.trim()).map(m => m.trim()))];
  if (!models.length) throw Error(`${source}未返回有效模型，原列表未更改`);
  return { models, ...(modelEfforts ? { modelEfforts } : {}), source, refreshedAt: new Date().toISOString(), sourceUpdatedAt: sourceUpdatedAt || null, ...(sourceUrl ? { sourceUrl } : {}), ...(cacheUpdatedAt ? { cacheUpdatedAt, cacheClientVersion } : {}), ...(cli ? { cli } : {}), persisted: false };
}
