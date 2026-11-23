import { recoverApiTurn } from './api-turn-recovery.mjs';
import { parseAgyModels } from './agy-models.mjs';
import { watchAgyLog } from './agy-log-watch.mjs';
import { recoverTruncatedReply } from './agy-transcript.mjs';
import { readBoundedJson, batchAgentSettings, createStaleCache, swapAgentProvider } from './request-utils.mjs';
import { validLocalRequest, publicPayload, liveGroupPayload, suppliedSecret } from './http-boundary.mjs';
import { loadRemoteConfig, isRemoteRequest, remoteRouteAllowed, remoteMutationOk, hasSession, sessionCookie, createLoginGuard, LOGIN_PAGE } from './remote-access.mjs';
import { createMobileApi } from './mobile-api.mjs';
import { beginConnectorDiagnostics } from './claude-connector-diagnostics.mjs';
import { createPublicProgress, earlierPublicProgress } from './public-progress.mjs';
import { effectiveEffort } from './frontend-next/src/model-capabilities.mjs';
import { modelIds, mergeModelEdits, selectModel, editModelList, mergeDiscoveredModels } from './frontend-next/src/model-catalog.mjs';
import { discoverCli, findExecutable } from './cli-discovery.mjs';
import { parseSavedState, saveStateFile, atomicWrite } from './state-storage.mjs';
import { mentionTokens, unresolvedMentions } from './frontend-next/src/mention-core.mjs';
import { refreshAgentModels } from './model-refresh.mjs';
import { normalizeChatAttachments, formatChatAttachments } from './chat-attachments.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
// spawn/execFile 用各系统通用的版本（Windows 能启动 npm 装的 .cmd、不弹黑窗口），名字不变，测试会按名字抽函数。
import { spawnCli as spawn, execFileCli as execFile, execFileSyncCli as execFileSync, killProcessTree, withExtraPath, extraPathDirs, describeLaunch, openWindowsTerminal, IS_MAC, IS_WIN } from './platform.mjs';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { activityContext, markActivity, activityStatus, shouldNotifyIdle, requestText, claudeResult } from './reply-runtime.mjs';
import { readCodexTurns, readClaudeContexts, previousUsage, codexUsage, agyTotals, previousAgyTotals, agyTurnUsage, repairUsageHistory, estimateUsageCost, recordUsageCall, summarizeAgentUsage, normalizeApiUsage } from './usage-accounting.mjs';

import { unreadPublicMessages, createKeyedQueue, readCompleteMarkdown, requireCompleteMarkdown, latestWritesPerPage, planBacklogSpill, BACKLOG_INLINE_LIMIT_BYTES, utf8Bytes } from './next-core.mjs';

const notionTokenContext = new AsyncLocalStorage();
const withDocumentLease = createKeyedQueue();
const withNotionPageLease = createKeyedQueue();
const runContext = new AsyncLocalStorage(); // 每轮回复的取消信号，贯穿 CLI、API 和工具调用。

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3210);
const HOME = os.homedir();

// Native CLI installs are resolved by actual version; Gugu launchers are fallbacks.
const CLI_PATHS = {
  codex: path.join(HOME, '.gugu/agents/mise-bin/codex'),
  claude: path.join(HOME, '.gugu/agents/mise-bin/claude'),
  agy: '',
  gemini: ''
};

const CODEX_MODELS_CACHE = path.join(HOME, '.codex/models_cache.json');
// 价格表：有 agent-hud（和本项目放在同一个上级文件夹）就从它同步，没有就用内置价格；也可用环境变量 MULTI_AI_PRICE_LIST 指定。
const AGENT_HUD_PRICE_LIST = process.env.MULTI_AI_PRICE_LIST || path.resolve(__dirname, '..', 'agent-hud/Sources/AgentHUDCore/Models/Catalog/ModelPriceList.swift');

const TEST_MODE = process.env.MULTI_AI_TEST_MODE === '1';
if (TEST_MODE && !process.env.MULTI_AI_DATA_DIR) throw new Error('测试模式必须指定独立 MULTI_AI_DATA_DIR');
const DATA_DIR = process.env.MULTI_AI_DATA_DIR ? path.resolve(process.env.MULTI_AI_DATA_DIR) : path.join(__dirname, 'data');
if (TEST_MODE && DATA_DIR === path.join(__dirname, 'data')) throw new Error('测试模式禁止使用真实 data 目录');
const GROUPS_DIR = path.join(DATA_DIR, 'groups');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
let committedState = null;
let storageFailure = null;
let state;
const runtimeEpoch = crypto.randomUUID();
let stateRevision = 0;
const AGY_MODELS_CACHE = path.join(DATA_DIR, 'agy_models_cache.json');
const AGY_LOG_DIR = path.join(HOME, '.gemini/antigravity-cli/log');
const AGY_CONVERSATIONS_DIR = path.join(HOME, '.gemini/antigravity-cli/conversations');

fs.mkdirSync(GROUPS_DIR, { recursive: true });

// Ensure rich PATH for child processes
const CHILD_ENV = withExtraPath(process.env, extraPathDirs(HOME));

const cliSelections = {};
async function refreshCliPaths() {
  CLI_PATHS.agy = findExecutable('agy', { home: HOME, env: CHILD_ENV });
  CLI_PATHS.gemini = findExecutable('gemini', { home: HOME, env: CHILD_ENV });
  if (TEST_MODE) return;
  await Promise.all(['codex', 'claude'].map(async kind => {
    try {
      const selected = await discoverCli(kind, { home: HOME, env: CHILD_ENV });
      CLI_PATHS[kind] = selected.bin;
      cliSelections[kind] = selected;
    } catch (error) {
      cliSelections[kind] = { error: error.message };
    }
  }));
}
await refreshCliPaths();

// Token estimation helper (accurate heuristic for Chinese + English + Code when exact usage is unavailable)
function estimateTokens(text = '') {
  if (!text) return 0;
  const str = String(text);
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk++;
    else other++;
  }
  // Roughly 1.5 tokens per CJK char in modern BPE, ~1 token per 3.8 ASCII chars
  return Math.max(1, Math.round(cjk * 1.45 + other / 3.8));
}

// Dynamically parse agent-hud's ModelPriceList.swift so all 10 vendors, models, and USD rates stay auto-synced without hardcoding
function loadDynamicCatalog(sourceText) {
  const pricing = {
    'gemini-4-argon': { vendor: 'Google', input: 2.0, cached: 0.20, output: 12.0 },
    'gpt-oss-120b': { vendor: 'OpenAI', input: 0.50, cached: 0.05, output: 2.0 },
    'deepseek-chat': { vendor: 'DeepSeek', input: 0.15, cached: 0.003, output: 0.60 },
    'deepseek-reasoner': { vendor: 'DeepSeek', input: 0.66, cached: 0.022, output: 1.98 }
  };
  const byVendor = {
    Anthropic: [],
    OpenAI: [],
    DeepSeek: [],
    Google: ['gemini-4-argon'],
    xAI: [],
    GLM: [],
    Moonshot: [],
    Qwen: [],
    MiniMax: [],
    MiMo: []
  };

  try {
    if (sourceText !== undefined || (!TEST_MODE && fs.existsSync(AGENT_HUD_PRICE_LIST))) {
      const swiftText = sourceText ?? fs.readFileSync(AGENT_HUD_PRICE_LIST, 'utf8');
      for (const rawLine of swiftText.split('\n')) {
        const line = rawLine.trim();
        if (!line.startsWith('"') || !line.includes(':')) continue;
        const mName = line.match(/^"([^"]+)"\s*:\s*(.+)$/);
        if (!mName) continue;
        const modelId = mName[1];
        const rhs = mName[2];
        // Skip alias dictionary entries (`"alias": "target"`)
        if (rhs.startsWith('"')) continue;

        let vendor = null;
        if (rhs.startsWith('claude(')) vendor = 'Anthropic';
        else if (rhs.startsWith('openAI(')) vendor = 'OpenAI';
        else if (rhs.includes('"DeepSeek"')) vendor = 'DeepSeek';
        else if (rhs.startsWith('xAI(')) vendor = 'xAI';
        else if (rhs.startsWith('google(')) vendor = 'Google';
        else if (rhs.startsWith('glm(')) vendor = 'GLM';
        else if (rhs.startsWith('kimi(')) vendor = 'Moonshot';
        else if (rhs.startsWith('qwen(')) vendor = 'Qwen';
        else if (rhs.includes('"MiniMax"')) vendor = 'MiniMax';
        else if (rhs.startsWith('mimo(')) vendor = 'MiMo';

        if (!vendor) continue;
        if (!byVendor[vendor]) byVendor[vendor] = [];
        if (!byVendor[vendor].includes(modelId)) byVendor[vendor].push(modelId);

        const nums = [...rhs.matchAll(/"([0-9.]+)"/g)].map(x => Number(x[1]));
        if (vendor === 'Anthropic' && nums.length >= 2) {
          const inp = nums[0];
          const out = nums[1];
          const readMatch = rhs.match(/read:\s*"([0-9.]+)"/);
          const cached = readMatch ? Number(readMatch[1]) : Number((inp / 10).toFixed(4));
          pricing[modelId] = { vendor, input: inp, cached, output: out };
        } else if (nums.length >= 3) {
          pricing[modelId] = { vendor, input: nums[0], cached: nums[1], output: nums[2] };
        }
      }
    }
  } catch (e) {
    console.error('Failed to parse ModelPriceList.swift:', e.message);
  }

  return { pricing, byVendor };
}

// Vendor presets for 1-click API addition (models auto-populated from ModelPriceList.swift + live /v1/models)
function getVendorPresets(catalog = loadDynamicCatalog()) {
  const { byVendor } = catalog;
  return [
    {
      vendor: 'DeepSeek',
      handle: 'DeepSeek',
      name: 'DeepSeek (API)',
      color: '#2563eb',
      baseUrl: 'https://api.deepseek.com/v1',
      models: [...new Set([...(byVendor.DeepSeek || []), 'deepseek-chat', 'deepseek-reasoner'])]
    },
    {
      vendor: 'Moonshot',
      handle: 'Kimi',
      name: 'Kimi / Moonshot (API)',
      color: '#0284c7',
      baseUrl: 'https://api.moonshot.cn/v1',
      models: byVendor.Moonshot || ['kimi-k3', 'kimi-k2.7-code']
    },
    {
      vendor: 'Qwen',
      handle: 'Qwen',
      name: 'Qwen 阿里百炼 (API)',
      color: '#4f46e5',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      models: [...new Set(['qwen3.8-max', 'qwen3.8-flash', ...(byVendor.Qwen || [])])]
    },
    {
      vendor: 'xAI',
      handle: 'Grok',
      name: 'Grok / xAI (API)',
      color: '#18181b',
      baseUrl: 'https://api.x.ai/v1',
      models: byVendor.xAI || ['grok-4.7', 'grok-4.6']
    },
    {
      vendor: 'GLM',
      handle: 'GLM',
      name: '智谱 GLM (API)',
      color: '#0d9488',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      models: byVendor.GLM || ['glm-5.3', 'glm-5.3-flash']
    },
    {
      vendor: 'MiniMax',
      handle: 'MiniMax',
      name: 'MiniMax (API)',
      color: '#e11d48',
      baseUrl: 'https://api.minimax.chat/v1',
      models: byVendor.MiniMax || ['minimax-m3', 'minimax-m2.7']
    },
    {
      vendor: 'MiMo',
      handle: 'MiMo',
      name: '小米 MiMo (API)',
      color: '#ea580c',
      baseUrl: 'https://api.xiaomimimo.com/v1',
      models: byVendor.MiMo?.length ? byVendor.MiMo : ['mimo-v2.6-pro', 'mimo-v2.6-flash']
    },
    {
      vendor: 'Doubao',
      handle: 'Doubao',
      name: '豆包 / 火山方舟 (API)',
      color: '#7c3aed',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      models: byVendor.Doubao?.length ? byVendor.Doubao : ['doubao-seed-2-1-pro-260628', 'doubao-seed-2-0-lite-260428']
    }
  ];
}

function calculateCostUsd(model = '', usage = {}) {
  return estimateUsageCost(model, usage, loadDynamicCatalog().pricing);
}

// Load Antigravity (agy) models dynamically from cache or `agy models` CLI output
function loadAgyModels(forceRefresh = false) {
  const defaultAgyBase = [
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-4-argon',
    'gemini-3.8-flash',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'gpt-oss-120b'
  ];
  try {
    if (!forceRefresh && fs.existsSync(AGY_MODELS_CACHE)) {
      const cached = JSON.parse(fs.readFileSync(AGY_MODELS_CACHE, 'utf8'));
      if (Array.isArray(cached.baseModels) && cached.baseModels.length > 0) {
        return cached.baseModels;
      }
    }
    if (!TEST_MODE && forceRefresh && fs.existsSync(CLI_PATHS.agy)) {
      const out = execFileSync(CLI_PATHS.agy, ['models'], { env: CHILD_ENV, timeout: 15000, encoding: 'utf8' });
      const list = parseAgyModels(out);
      if (list.length > 0) {
        atomicWrite(AGY_MODELS_CACHE, JSON.stringify({ updatedAt: new Date().toISOString(), baseModels: list }, null, 2));
        return list;
      }
    }
  } catch (e) {
    console.error('loadAgyModels fallback:', e.message);
  }
  if (!fs.existsSync(AGY_MODELS_CACHE)) {
    try {
      atomicWrite(AGY_MODELS_CACHE, JSON.stringify({ updatedAt: new Date().toISOString(), baseModels: defaultAgyBase }, null, 2));
    } catch {}
  }
  return defaultAgyBase;
}

// Load Codex models dynamically from ~/.codex/models_cache.json
function loadCodexModels() {
  try {
    if (!TEST_MODE && fs.existsSync(CODEX_MODELS_CACHE)) {
      const raw = JSON.parse(fs.readFileSync(CODEX_MODELS_CACHE, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw.models || raw.data || []);
      if (list.length > 0) {
        return list.map(m => ({
          id: m.slug || m.id,
          name: m.display_name || m.slug || m.id,
          description: m.description || '',
          defaultEffort: m.default_reasoning_level || 'high',
          efforts: (m.supported_reasoning_levels || []).map(x => typeof x === 'string' ? x : x.effort).filter(Boolean),
          contextWindow: Number.isFinite(m.context_window) ? m.context_window : null
        }));
      }
    }
  } catch (e) {
    console.error('Failed to read codex models_cache.json:', e.message);
  }
  const { byVendor } = loadDynamicCatalog();
  return (byVendor.OpenAI || ['gpt-6-astra', 'gpt-6.1-sol']).map(id => ({
    id,
    name: id,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
  }));
}

// 体检页显示：在哪个系统上、用的哪个程序文件、怎么启动的（Windows 上区分 .exe 和 npm 的 .cmd 包装）
function launchInfo(installed, bin) {
  return { platform: process.platform, ...(installed ? { launch: describeLaunch(bin) } : {}) };
}

// Check CLI installation and auth status (including Antigravity `agy` CLI)
async function checkCliStatuses() {
  if (TEST_MODE) return Object.fromEntries(['codex', 'claude', 'gemini'].map(id => [id, { installed: false, loggedIn: false }]));
  const codexInstalled = await fileExists(CLI_PATHS.codex);
  const codexAuthFile = path.join(HOME, '.codex/auth.json');
  const codexLoggedIn = codexInstalled && await fileExists(codexAuthFile) && await fs.promises.stat(codexAuthFile).then(info => info.size > 20, () => false);

  const claudeInstalled = await fileExists(CLI_PATHS.claude);
  let claudeLoggedIn = false;
  if (claudeInstalled) {
    try {
      const out = await new Promise((resolve, reject) => execFile(CLI_PATHS.claude, ['auth', 'status'], { env: CHILD_ENV, timeout: 3000, encoding: 'utf8' }, (error, stdout) => error ? reject(error) : resolve(stdout)));
      const parsed = JSON.parse(out);
      claudeLoggedIn = Boolean(parsed.loggedIn);
    } catch {
      claudeLoggedIn = false;
    }
  }

  const agyInstalled = await fileExists(CLI_PATHS.agy);
  const agyInstallId = path.join(HOME, '.gemini/antigravity-cli/installation_id');
  const geminiInstalled = agyInstalled || await fileExists(CLI_PATHS.gemini);
  const geminiCreds = path.join(HOME, '.gemini/oauth_creds.json');
  const geminiEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const geminiLoggedIn = (agyInstalled && await fileExists(agyInstallId)) || ( geminiInstalled && (await fileExists(geminiCreds) || geminiEnvKey) );

  return {
    codex: { installed: codexInstalled, loggedIn: codexLoggedIn, bin: CLI_PATHS.codex, ...cliSelections.codex, ...launchInfo(codexInstalled, CLI_PATHS.codex) },
    claude: { installed: claudeInstalled, loggedIn: claudeLoggedIn, bin: CLI_PATHS.claude, ...cliSelections.claude, ...launchInfo(claudeInstalled, CLI_PATHS.claude) },
    gemini: { installed: geminiInstalled, loggedIn: geminiLoggedIn, bin: agyInstalled ? CLI_PATHS.agy : CLI_PATHS.gemini, ...launchInfo(geminiInstalled, agyInstalled ? CLI_PATHS.agy : CLI_PATHS.gemini) }
  };
}

// Default agents roster — ALL models dynamically pulled from ~/.codex/models_cache.json, ModelPriceList.swift, and `agy models`!
function createDefaultAgents() {
  const codexModels = loadCodexModels().map(m => m.id);
  const { byVendor } = loadDynamicCatalog();
  const agyModels = loadAgyModels(false);
  const googleCatalog = byVendor.Google || [];
  const mergedGeminiAndAgy = [...new Set([...agyModels, ...googleCatalog])];

  return [
    {
      id: 'chatgpt',
      handle: 'ChatGPT',
      name: 'ChatGPT (CLI 订阅)',
      type: 'cli-codex',
      isSubscription: true,
      cleanPrompt: true,
      avatar: 'G',
      color: '#10a37f',
      defaultModel: 'gpt-6.2-astra',
      defaultEffort: 'xhigh',
      models: codexModels.length ? codexModels : ['gpt-6.2-astra'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      systemPrompt: '你是群聊中的 @ChatGPT。请直接用中文简洁、自然地回答，不要带编程助手套话。'
    },
    {
      id: 'chatgpt-api',
      handle: 'ChatGPT-API',
      name: 'ChatGPT (API)',
      type: 'custom-api',
      isSubscription: false,
      cleanPrompt: true,
      avatar: 'A',
      color: '#0ea5e9',
      baseUrl: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      apiKey: TEST_MODE ? '' : process.env.OPENAI_API_KEY || '',
      defaultModel: 'gpt-6-astra',
      defaultEffort: 'xhigh',
      models: byVendor.OpenAI?.length ? byVendor.OpenAI : ['gpt-6-astra', 'gpt-6.1-sol'],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      systemPrompt: '你是群聊中的 @ChatGPT-API。请直接用中文简洁回答。'
    },
    {
      id: 'claude',
      handle: 'Claude',
      name: 'Claude (Code 订阅)',
      type: 'cli-claude',
      isSubscription: true,
      cleanPrompt: true,
      avatar: 'C',
      color: '#d97757',
      defaultModel: 'claude-opus-5-5',
      defaultEffort: 'xhigh',
      models: byVendor.Anthropic?.length ? byVendor.Anthropic : ['claude-opus-5-5', 'claude-sonnet-5-5'],
      // 各型号实际档位由 model-capabilities.mjs 的 claudeEfforts 按型号判断，这里只是兜底
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      systemPrompt: '你是群聊中的 @Claude。请直接用中文简洁、自然地回答，不要带编程终端套话。'
    },
    {
      id: 'gemini',
      handle: 'Gemini',
      name: 'Gemini / Antigravity (agy 订阅)',
      type: 'cli-gemini',
      isSubscription: true,
      cleanPrompt: true,
      avatar: 'M',
      color: '#6366f1',
      defaultModel: 'gemini-4-neon',
      defaultEffort: 'high',
      models: mergedGeminiAndAgy,
      // 兜底档位：agy 没报档位的型号用这个；各型号实际档位存在 modelEfforts（「拉取模型」和启动时读 `agy models`）
      efforts: ['low', 'medium', 'high'],
      systemPrompt: '你是群聊中的 @Gemini。请直接用中文简洁、自然地回答，不要带终端编程套话。'
    }
  ];
}

// Keep the per-group CLI cwd path so existing Claude session logs remain resumable.
function ensureGroupFilesDir(groupId) {
  const dir = path.join(GROUPS_DIR, groupId, 'files');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function createInitialGroup(name = '默认多 AI 协作群') {
  const id = 'grp_' + Date.now().toString(36);
  ensureGroupFilesDir(id);
  return {
    id,
    name,
    createdAt: new Date().toISOString(),
    nextSeq: 1,
    messages: [],
    agentStates: {},
    notionConfig: { token: '', pageId: '', lastSyncAt: null },
  };
}

function instanceColor(id) {
  const hue = parseInt(crypto.createHash('sha256').update(id).digest('hex').slice(0, 6), 16) % 360;
  return `hsl(${hue} 40% 43%)`;
}

// Credentials and capabilities are resolved from the base at use time, never persisted per instance.
function groupAgents(group) {
  const instances = (group?.agentInstances || []).filter(instance => !instance.removedAt).flatMap(instance => {
    const base = state.agents.find(a => a.id === instance.baseAgentId);
    if (!base) return [];
    return [{ ...base, ...instance, color: instance.color || instanceColor(instance.id), shortLabel: instance.shortLabel || instance.handle.slice(-6), systemPrompt: (base.systemPrompt || '').split('@' + base.handle).join('@' + instance.handle) }];
  });
  const roster = [...state.agents, ...instances].map(agent => ({ ...agent, defaultModel: selectModel(agent, agent.defaultModel) }));
  const activeHandles = new Set(roster.flatMap(a => [a.handle, a.id]).map(h => h.toLowerCase()));
  const reservedHandles = [...new Set((group?.agentInstances || []).flatMap(a => [...(a.previousHandles || []), ...(a.removedAt ? [a.handle] : [])]))].filter(h => !activeHandles.has(h.toLowerCase()));
  return roster.map(agent => ({ ...agent, reservedHandles }));
}

// 用户定的默认型号还没上线时先用替身，上线后（模型列表里出现）自动换回（2026-11-23）
const WANTED_DEFAULTS = { 'chatgpt-api': { wanted: 'gpt-6.2-astra', standIn: 'gpt-6-astra' } };
function followWantedDefault(agent) {
  const rule = WANTED_DEFAULTS[agent?.id];
  if (rule && agent.defaultModel === rule.standIn && modelIds(agent.models).includes(rule.wanted)) agent.defaultModel = rule.wanted;
}

// Sync built-in agents' model lists with the dynamic catalog on every load/refresh
function syncAgentsWithDynamicCatalog(s) {
  const defaults = createDefaultAgents();
  if (!Array.isArray(s.agents)) s.agents = defaults;

  for (const def of defaults) {
    const existing = s.agents.find(a => a.id === def.id);
    if (!existing) {
      if (def.id === 'chatgpt-api') {
        const idx = s.agents.findIndex(a => a.id === 'chatgpt');
        s.agents.splice(idx >= 0 ? idx + 1 : 1, 0, def);
      } else {
        s.agents.push(def);
      }
    } else {
      if (existing.cleanPrompt === undefined) existing.cleanPrompt = true;
      if (existing.isSubscription === undefined) existing.isSubscription = def.isSubscription;
      if (!existing.avatar || existing.avatar.length > 2) existing.avatar = def.avatar;
      existing.name = def.name;
      existing.efforts = def.efforts;
      // Always merge freshly discovered catalog models into built-in agents so new models appear automatically
      existing.models = mergeDiscoveredModels(existing, def.models);
      if (!existing.defaultModel || !existing.models.includes(existing.defaultModel)) {
        existing.defaultModel = selectModel(existing, def.defaultModel);
      }
      // 用户定的默认（只迁一次，之后用户自己改的不覆盖）：2026-11-18 GPT 用 6.2 Astra；2026-11-23 Gemini 用 Neon
      const wanted = { chatgpt: 'gpt-6.2-astra', 'chatgpt-api': 'gpt-6.2-astra' }[def.id];
      if (wanted && (s.modelDefaultsRev || 0) < 2 && existing.models.includes(wanted)) existing.defaultModel = wanted;
      // ChatGPT-API 暂用 6 Astra（接口还没有 6.2）；拉取模型后出现 6.2 Astra 就自动换成用户定的默认
      if (def.id === 'chatgpt-api') followWantedDefault(existing);
      if (def.id === 'gemini' && (s.modelDefaultsRev || 0) < 3 && existing.models.includes('gemini-4-neon')) existing.defaultModel = 'gemini-4-neon';
    }
  }
  s.modelDefaultsRev = 3;
  delete s.presets; // 早期快捷按钮，前端已改用 promptPresets

  for (const g of s.groups || []) {
    ensureGroupFilesDir(g.id);
  }
}

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try {
      const original = fs.readFileSync(STATE_FILE, 'utf8');
      const s = parseSavedState(original);
      // Keep one pre-migration snapshot even after subsequent normal saves.
      atomicWrite(`${STATE_FILE}.startup.bak`, original);
      syncAgentsWithDynamicCatalog(s);
      for (const g of s.groups || []) {
        // No turn survives a restart; leftover progress from a killed call would show as "未完成" forever.
        delete g.pendingPublicProgress;
        for (const [agentId, st] of Object.entries(g.agentStates || {})) {
          if (st && typeof st === 'object') recoverApiTurn(st, g, agentId);
        }
      }
      if (!TEST_MODE) repairUsageHistory(s, { filesDirFor: id => path.join(GROUPS_DIR, id, 'files'), calculateCost: calculateCostUsd, estimateTokens });
      saveState(s);
      return s;
    } catch (e) {
      throw new Error(`聊天存档读取或迁移失败，已停止启动并保留原文件：${e.message}。可检查 state.json.bak / state.json.startup.bak 恢复；不会自动创建空聊天。`, { cause: e });
    }
  }
  if (fs.existsSync(`${STATE_FILE}.bak`) || fs.existsSync(`${STATE_FILE}.startup.bak`)) {
    throw new Error('state.json 缺失但备份仍在，已停止启动，请先从备份恢复；不会新建空存档。');
  }
  const initialGroup = createInitialGroup('多 AI 核心策划群');
  const initialState = {
    agents: createDefaultAgents(),
    groups: [initialGroup],
    activeGroupId: initialGroup.id
  };
  saveState(initialState);
  return initialState;
}

function storageFault(error) {
  if (committedState) state = structuredClone(committedState);
  storageFailure ||= new Error('本地保存失败，已暂停写入和回复，请检查磁盘后重启。内存已恢复到最后一次成功存档。', { cause: error });
  storageFailure.status = 503;
  // Active workers must not continue using references to an uncommitted state.
  if (committedState) for (const run of liveRuns.values()) run.controller.abort(storageFailure);
  stateRevision++;
  return storageFailure;
}

function saveState(candidate) {
  if (storageFailure) {
    if (committedState) state = structuredClone(committedState);
    throw storageFailure;
  }
  try { saveStateFile(STATE_FILE, candidate); }
  catch (error) {
    // A directory fsync error may occur after the primary rename already committed.
    let committed = false;
    try { committed = JSON.stringify(parseSavedState(fs.readFileSync(STATE_FILE, 'utf8'))) === JSON.stringify(candidate); } catch {}
    if (!committed) throw storageFault(error);
    console.error('存档已替换，但目录持久化确认失败；请检查磁盘。');
  }
  committedState = structuredClone(candidate);
  stateRevision++;
}

state = loadState();

async function fileExists(file) {
  try { await fs.promises.access(file); return true; } catch { return false; }
}
const bootstrapMetadata = createStaleCache({ cliStatuses: Object.fromEntries(['codex', 'claude', 'gemini'].map(id => [id, { installed: false, loggedIn: false }])), codexModels: loadCodexModels(), vendorPresets: getVendorPresets() }, async () => {
  await refreshCliPaths();
  const [cliStatuses, rawCodex, priceText] = await Promise.all([
    checkCliStatuses(),
    TEST_MODE ? null : fs.promises.readFile(CODEX_MODELS_CACHE, 'utf8').catch(() => null),
    TEST_MODE ? '' : fs.promises.readFile(AGENT_HUD_PRICE_LIST, 'utf8').catch(() => ''),
  ]);
  const catalog = loadDynamicCatalog(priceText);
  let codexModels;
  try {
    const raw = JSON.parse(rawCodex || 'null');
    const list = Array.isArray(raw) ? raw : (raw?.models || raw?.data || []);
    if (list.length) codexModels = list.map(m => ({ id: m.slug || m.id, name: m.display_name || m.slug || m.id,
      description: m.description || '', defaultEffort: m.default_reasoning_level || 'high',
      efforts: (m.supported_reasoning_levels || []).map(x => typeof x === 'string' ? x : x.effort).filter(Boolean),
      contextWindow: Number.isFinite(m.context_window) ? m.context_window : null }));
  } catch {}
  codexModels ||= (catalog.byVendor.OpenAI.length ? catalog.byVendor.OpenAI : ['gpt-6-astra', 'gpt-6.1-sol']).map(id => ({ id, name: id, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }));
  return { cliStatuses, codexModels, vendorPresets: getVendorPresets(catalog) };
});
// Warm once before listening. Later bootstrap requests return cached metadata
// immediately while a single asynchronous refresh runs in the background.
await bootstrapMetadata.refresh().catch(error => console.error('启动元数据探测失败，将后台重试：', error.message));

function groupRevision() {
  return `${runtimeEpoch}:${stateRevision}`;
}

// Build clean system instructions for an agent (used when cleanPrompt=true to replace CLI coding prompt)
function buildCleanSystemInstructions(group, agent) {
  const lines = [];
  lines.push(agent.systemPrompt || `你是「${group.name}」多 AI 群聊中的 @${agent.handle}。请直接用中文回答。`);
  lines.push(`仅在用户明确要求执行工具时才调用工具；普通聊天、剧情/方案讨论请直接回答正文，不要输出任何终端编程套话。`);
  if (agent.type === 'cli-claude') {
    lines.push(`Notion 连接每条回复都重新建立，之前连不上不代表现在连不上。要读 Notion 时必须实际调用一次；工具不在列表里就先用 ToolSearch 查 select:mcp__claude_ai_Notion__notion-fetch（它会等连接）。调用真的报错才说读不到，并写明报错原文。`);
  }
  if (agent.type === 'cli-gemini') {
    // 2026-11-16 实测：agy 转工具参数时，只要对象里有含英文冒号的键名，整个参数会被清成 null/[]/true（与模型、上下文长短无关）。
    lines.push(`调用 Notion 工具的已知限制：参数里任何键名都不能含英文冒号「:」，否则整组参数会被清空（报 parent: Invalid input、pages 为空等）。数据库的日期属性不要用 date:日期:start 这种展开写法，直接写 "日期":"YYYY-MM-DD"（Notion 认这种简写）。不要设置 allow_async。`);
  }
  return lines.join('\n');
}

// Build incremental prompt so each AI only catches up on unread group chat floors (NEVER other AIs' private tool calls!)
function publicMessageText(group, message, includeAttachments = true) {
  const publicText = String(message.content || '').replace(
    /<file\s+path=["'][^"']+["']\s*>[\s\S]*?<\/file>/gi,
    '[共享文档内容未加入上下文]'
  );
  return publicText + (includeAttachments ? formatChatAttachments(message.attachments) : (message.attachments?.length ? `\n[本楼层附件已提供：${message.attachments.map(a => a.name).join('、')}；此处不重复正文]` : ''));
}

function buildIncrementalPrompt({ group, agent, agentState, upToSeq, instruction, spillDir = '<群文件夹>/_backlog' }) {
  const lastRead = agentState.lastReadSeq || 0;
  // 读到 upToSeq 为止、上次没读过的楼层；跳过对 AI 隐身的楼层和它自己发的（自己说过的话已在它的会话里）
  // m.content 只有群聊公开发言，不含其他 AI 的私人工具调用
  const fresh = unreadPublicMessages(group, agent.id, lastRead, upToSeq);
  // 最后一条若是我发的，单独作为「当前楼层」
  let current = null;
  let unreadFloors = fresh;
  if (fresh.length && fresh[fresh.length - 1].role === 'user') {
    current = fresh[fresh.length - 1];
    unreadFloors = fresh.slice(0, -1);
  }

  const isResuming = Boolean(agentState.sessionId);
  const currentInstructions = buildCleanSystemInstructions(group, agent);
  const promptConfig = crypto.createHash('sha256').update(JSON.stringify([agent.handle, currentInstructions, agent.cleanPrompt !== false])).digest('hex');
  const deliveredAttachments = new Set(isResuming ? (agentState.attachmentReadSeqs || []) : []);
  const includedAttachmentSeqs = fresh.filter(m => m.attachments?.length).map(m => m.seq);
  let header = '';
  if (!isResuming && agent.cleanPrompt === false) {
    header += `${currentInstructions}\n\n`;
  }
  if (isResuming && agentState.promptConfig !== promptConfig) {
    header += `[群角色配置已更新，以本次说明为准；成员为 @${agent.handle}，纯净提示词模式${agent.cleanPrompt !== false ? '开启' : '关闭'}]\n${currentInstructions}\n[配置更新结束]\n\n`;
  }


  const senderOf = m => (m.role === 'user' ? '我' : `@${m.senderHandle || m.senderName}`);
  let currentPrompt = current ? `【当前楼层 #${current.seq} 我】：\n${publicMessageText(group, current)}` : '';
  if (instruction) currentPrompt += (currentPrompt ? '\n\n' : '') + instruction;
  if (!currentPrompt) currentPrompt = '【轮到你发言】请接着上面的群聊回复。';
  // Explicit reply references are public text only and bypass this agent's read cursor.
  const trigger = group.messages.findLast(m => m.role === 'user' && !m.ignored && m.seq <= upToSeq);
  const reference = trigger?.meta?.replyToSeq && group.messages.find(m => m.seq === trigger.meta.replyToSeq && !m.ignored && !['system', 'error'].includes(m.role));
  if (reference) {
    const includeAttachments = !deliveredAttachments.has(reference.seq) && !includedAttachmentSeqs.includes(reference.seq);
    currentPrompt = `[明确引用楼层 #${reference.seq} ${senderOf(reference)}]\n${publicMessageText(group, reference, includeAttachments)}\n[引用结束]\n\n` + currentPrompt;
    if (includeAttachments && reference.attachments?.length) includedAttachmentSeqs.push(reference.seq);
  }
  let unreadTokens = 0;
  let unreadBlock = '';
  let spillFiles = [];
  if (unreadFloors.length > 0) {
    const rangeLabel = `#${unreadFloors[0].seq}~#${unreadFloors[unreadFloors.length - 1].seq}`;
    const floors = unreadFloors.map(m => ({ seq: m.seq, text: `【#${m.seq} ${senderOf(m)}】：${publicMessageText(group, m)}\n` }));
    const limit = BACKLOG_INLINE_LIMIT_BYTES[agent.type];
    const otherBytes = utf8Bytes(header + currentPrompt) + 6000; // 留出新会话开头的系统说明
    const plan = planBacklogSpill(floors, { inlineBudgetBytes: Number.isFinite(limit) ? limit - otherBytes : Infinity });
    unreadBlock = `[群聊增量补读 ${rangeLabel}（你上次已读至 #${lastRead}，以下仅为你漏读的新楼层公共发言，不含其他 AI 的私人工具调用）]\n`;
    if (plan.files.length) {
      const pad = String(plan.files.length).length;
      spillFiles = plan.files.map((f, i) => ({ name: `part${String(i + 1).padStart(pad, '0')}_floor${f.fromSeq}-${f.toSeq}.md`, ...f }));
      const firstInline = plan.inline[0]?.seq;
      unreadBlock += `[楼层太多，一条消息放不下：#${unreadFloors[0].seq}~#${spillFiles.at(-1).toSeq} 按顺序存成了 ${spillFiles.length} 个文件，每个不超过 4 万字节，读文件工具一次就能读完。`
        + `回答前必须用读文件工具按顺序把这 ${spillFiles.length} 个文件全部读完（一个都不能跳过），读完前不要回答；`
        + `${firstInline ? `之后的 #${firstInline} 起直接写在下面。` : ''}回答第一句写明「已读补读文件 ${spillFiles.length} 个」，有文件读不到就写出是哪个和报错原文。文件只用来补读，不要修改。]\n`
        + spillFiles.map(f => `${spillDir}/${f.name}`).join('\n') + '\n';
    }
    for (const f of plan.inline) unreadBlock += f.text;
    unreadBlock += `[增量补读结束]\n\n`;
    unreadTokens = estimateTokens(floors.map(f => f.text).join(''));
  }

  const fullPrompt = header + unreadBlock + currentPrompt;

  return {
    fullPrompt,
    includedAttachmentSeqs,
    spillFiles,
    promptConfig,
    promptTokensEst: estimateTokens(fullPrompt),
    unreadTokensEst: unreadTokens,
    triggerTokensEst: estimateTokens(currentPrompt),
    unreadCount: unreadFloors.length,
    unreadFrom: unreadFloors.length > 0 ? unreadFloors[0].seq : null,
    unreadTo: unreadFloors.length > 0 ? unreadFloors[unreadFloors.length - 1].seq : null,
    previousCursor: lastRead,
    reusedSession: isResuming
  };
}

function runSpawn(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const signal = runContext.getStore();
    signal?.throwIfAborted();
    markActivity('cli');
    const child = spawn(bin, args, {
      cwd: options.cwd || process.cwd(),
      env: { ...CHILD_ENV, ...(options.env || {}) },
      stdio: [options.input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      detached: true
    });
    let stdout = '';
    let stderr = '';
    let inputError;
    let progressError;
    let watchError;
    if (child.stdin) {
      // end() queues the complete string with backpressure, then closes the pipe.
      // A CLI exiting early must not turn EPIPE into an uncaught server error.
      child.stdin.on('error', error => { inputError = error; });
      child.stdin.end(options.input, 'utf8');
    }
    const onAbort = () => {
      // CLI 启动器和它启动的工具进程一起终止，只影响本次调用的进程组。
      if (child.pid) {
        try { killProcessTree(child.pid); }
        catch (err) { if (err.code !== 'ESRCH') reject(err); }
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    // 可选：CLI 卡死不退出时由外部判定失败（目前只有 agy 用），结束进程组并带上原因。
    const watcher = options.failureWatch?.(child.pid, message => {
      watchError = new Error(message);
      onAbort();
    });
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      watcher?.stop();
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; markActivity('cli'); watcher?.noteOutput(); try { options.publicProgress?.write(d); } catch (error) { progressError = error; onAbort(); } });
    child.stderr.on('data', d => { stderr += d; markActivity('cli'); });
    child.on('error', err => {
      cleanup();
      reject(err);
    });
    child.on('close', code => {
      cleanup();
      try { options.publicProgress?.end(); } catch (error) { progressError = error; }
      if (watchError) reject(Object.assign(watchError, { stdout, stderr, code }));
      else if (signal?.aborted) reject(Object.assign(new Error(signal.reason?.message || '已叫停'), { stdout, stderr, code }));
      else if (progressError) reject(Object.assign(progressError, { stdout, stderr, code }));
      else if (inputError && code === 0) reject(Object.assign(new Error(`CLI 未完整读取提示词：${inputError.message}`), { stdout, stderr, code }));
      else resolve({ code, stdout, stderr });
    });
  });
}

// Recover only real session identifiers emitted by a CLI, never invented IDs.
function recoverCliSession(stdout = '', type, fallback = null) {
  let id = fallback;
  for (const line of String(stdout || '').split('\n')) {
    try {
      const event = JSON.parse(line);
      const value = type === 'cli-codex' ? event.thread_id || event.session_id
        : type === 'cli-claude' ? event.session_id
        : event.conversation_id || event.step_update?.conversation_id || event.result?.conversation_id;
      if (typeof value === 'string' && value.trim()) id = value.trim();
    } catch { /* partial/non-JSON lines contain no trustworthy session ID */ }
  }
  return id;
}

// Keep available CLI receipts even when the process failed or was cancelled.
function recoverCliUsage(stdout = '', type, previous = {}) {
  const events = String(stdout || '').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  if (type === 'cli-codex') {
    const receipt = events.findLast(event => event.type === 'turn.completed' && event.usage)?.usage;
    if (receipt) return { ...codexUsage(receipt, previous.sessionTotals, 0, 0, null), measurement: 'partial', contextTokens: null, contextDeltaTokens: null };
  }
  if (type === 'cli-claude') {
    const result = events.findLast(event => event.type === 'result');
    const receipt = result?.usage;
    if (receipt) return {
      inputTokens: (receipt.input_tokens || 0) + (receipt.cache_creation_input_tokens || 0) + (receipt.cache_read_input_tokens || 0),
      cachedTokens: receipt.cache_read_input_tokens || 0, outputTokens: receipt.output_tokens ?? null,
      billableOutputTokens: receipt.output_tokens ?? null,
      exactCostUsd: typeof result.total_cost_usd === 'number' ? Math.max(0, result.total_cost_usd - (previous.sessionCostUsd || 0)) : undefined,
      sessionCostUsd: result.total_cost_usd, contextTokens: null, contextDeltaTokens: null, measurement: 'partial'
    };
    // Partial stream receipts are keyed by message ID, since repeated deltas are not new calls.
    const messages = new Map();
    for (const event of events) {
      if (event.type === 'assistant' && event.message?.id && event.message.usage) messages.set(event.message.id, event.message.usage);
    }
    if (messages.size) {
      let inputTokens = 0, cachedTokens = 0, outputTokens = 0;
      for (const u of messages.values()) { inputTokens += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0); cachedTokens += u.cache_read_input_tokens || 0; outputTokens += u.output_tokens || 0; }
      return { inputTokens, cachedTokens, outputTokens, billableOutputTokens: outputTokens, measurement: 'partial', contextTokens: null, contextDeltaTokens: null };
    }
  }
  if (type === 'cli-gemini') {
    const receipt = events.findLast(event => event.result?.usage)?.result.usage || events.findLast(event => event.step_update?.usage)?.step_update.usage;
    const totals = agyTotals(receipt);
    if (totals) {
      const turn = agyTurnUsage(totals, previous.sessionTotals?.source === 'agy' ? previous.sessionTotals : null);
      return { inputTokens: turn.inputTokens, cachedTokens: turn.cachedTokens, outputTokens: turn.outputTokens, billableOutputTokens: turn.outputTokens + turn.thinkingTokens, sessionTotals: totals, measurement: 'partial', contextTokens: null, contextDeltaTokens: null };
    }
  }
  return { measurement: 'unknown', inputTokens: null, cachedTokens: null, outputTokens: null, contextTokens: null, contextDeltaTokens: null };
}

// Execute Codex CLI with session resume + cleanPrompt override + private tool call & token extraction
async function invokeCodexCli({ group, agent, agentState, model, effort, promptText, skillDirs, publishProgress }) {
  await refreshCliPaths();
  if (cliSelections.codex?.error) throw new Error(cliSelections.codex.error);
  const filesDir = ensureGroupFilesDir(group.id);
  const previous = previousUsage(group, agent.id, agentState.sessionId);
  const loggedTotals = readCodexTurns(agentState.sessionId).at(-1)?.totals;
  const beforeTotals = Object.fromEntries(['input_tokens', 'cached_input_tokens', 'output_tokens'].map(key => [key, Math.max(loggedTotals?.[key] || 0, previous.sessionTotals?.[key] || 0)]));
  const tmpOutFile = path.join(os.tmpdir(), `codex_last_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`);
  let cleanInstrFile = null;

  const args = ['exec'];
  if (agentState.sessionId) {
    args.push('resume', agentState.sessionId);
  } else {
    args.push('-C', filesDir, '-s', 'workspace-write');
    for (const sDir of skillDirs) {
      args.push('--add-dir', sDir);
    }
  }

  // Override Codex CLI's built-in coding agent base_instructions when cleanPrompt is enabled
  if (agent.cleanPrompt !== false) {
    cleanInstrFile = path.join(os.tmpdir(), `codex_instr_${crypto.randomUUID()}.md`);
    fs.writeFileSync(cleanInstrFile, buildCleanSystemInstructions(group, agent), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    args.push('-c', `model_instructions_file="${cleanInstrFile}"`);
  }

  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  args.push(
    '--skip-git-repo-check',
    // 每条回复都是新进程，默认每次启动都会预取几十 MB 的插件目录，手机热点扛不住
    '-c', 'features.plugin_discovery_prefetch=false',
    '-m', model || agent.defaultModel || modelIds(agent.models)[0],
    '--json',
    '-o', tmpOutFile,
    '-'
  );

  let spawned;
  try {
    spawned = await runSpawn(CLI_PATHS.codex, args, { cwd: filesDir, input: promptText, publicProgress: createPublicProgress('codex', publishProgress) });
  } catch (err) {
    fs.rmSync(tmpOutFile, { force: true });
    err.sessionId = recoverCliSession(err.stdout, 'cli-codex', agentState.sessionId);
    throw err;
  } finally {
    if (cleanInstrFile) fs.rmSync(cleanInstrFile, { force: true });
  }
  const { code, stdout, stderr } = spawned;

  let detectedSessionId = agentState.sessionId;
  let fallbackText = '';
  let exactUsage = null;
  const privateToolCalls = []; // Recorded only in private session metadata, never injected into group chat!

  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed);
      if (evt.thread_id) detectedSessionId = evt.thread_id;
      if (evt.session_id) detectedSessionId = evt.session_id;

      // Capture final turn token usage from Codex JSON stream
      if (evt.type === 'turn.completed' && evt.usage) {
        exactUsage = evt.usage;
      }

      // Capture internal tool calls & reasoning items (these stay in Codex's private session!)
      if (evt.type === 'item.completed' && evt.item) {
        const it = evt.item;
        if (it.type === 'agent_message' && it.text && (!it.channel || ['commentary', 'final'].includes(it.channel))) {
          fallbackText = it.text;
        } else if (it.type === 'command_execution') {
          const cmdStr = Array.isArray(it.command) ? it.command.join(' ') : (it.command || '命令执行');
          const outLen = estimateTokens((it.aggregated_output || '') + cmdStr);
          privateToolCalls.push({ type: '终端命令', summary: String(cmdStr).slice(0, 60), tokens: outLen });
        } else if (it.type === 'file_change') {
          privateToolCalls.push({ type: '文件读写', summary: '修改群共享文档', tokens: 120 });
        } else if (it.type === 'mcp_tool_call' || it.type === 'web_search') {
          privateToolCalls.push({ type: it.type, summary: it.tool_name || it.query || '内置工具', tokens: 180 });
        } else if (it.type === 'reasoning' && it.text) {
          privateToolCalls.push({ type: '内部推理链', summary: '内部推理（不展示正文）', tokens: estimateTokens(it.text) });
        }
      }
      if (evt.msg?.type === 'agent_message' && evt.msg?.message && (!evt.msg.channel || ['commentary', 'final'].includes(evt.msg.channel))) {
        fallbackText = evt.msg.message;
      }
    } catch {}
  }

  let reply = '';
  if (fs.existsSync(tmpOutFile)) {
    reply = fs.readFileSync(tmpOutFile, 'utf8').trim();
    try { fs.unlinkSync(tmpOutFile); } catch {}
  }
  if (!reply) reply = fallbackText.trim();

  if (code !== 0) {
    throw Object.assign(new Error(`Codex CLI 执行失败 (code ${code}): ${(stderr || stdout).slice(-400)}`), { stdout, sessionId: detectedSessionId });
  }

  const finalReply = reply || '(已完成操作，无额外文本输出)';
  const replyTokens = estimateTokens(finalReply);
  const privateToolTokens = privateToolCalls.reduce((s, t) => s + (t.tokens || 0), 0);

  const snapshot = exactUsage && readCodexTurns(detectedSessionId).findLast(t =>
    t.totals.input_tokens === exactUsage.input_tokens && t.totals.output_tokens === exactUsage.output_tokens);
  const measured = exactUsage ? codexUsage(exactUsage, beforeTotals, replyTokens, privateToolTokens, snapshot) : {
    inputTokens: null, cachedTokens: null, outputTokens: null,
    privateToolTokens, billableOutputTokens: null, cacheKnown: false, measurement: 'unknown', contextTokens: null
  };

  return {
    reply: finalReply,
    sessionId: detectedSessionId || agentState.sessionId || ('codex_' + Date.now().toString(36)),
    usage: {
      ...measured,
      privateToolCalls
    }
  };
}

const CLAUDE_NOTION_READ_TOOLS = [
  'notion-search', 'notion-fetch', 'notion-get-comments', 'notion-get-users', 'notion-get-teams',
  'notion-get-self', 'notion-query-data-sources', 'notion-query-multiple-data-sources',
  'notion-list-recent-pages', 'notion-list-shared-pages', 'notion-list-private-pages',
  'notion-list-favorite-pages', 'notion-list-page-backlinks', 'notion-memory-search'
].map((t) => `mcp__claude_ai_Notion__${t}`);

// Execute Claude Code CLI with session resume + --system-prompt override + JSON usage parsing
async function invokeClaudeCli({ group, agent, agentState, model, effort, promptText, skillDirs, publishProgress }) {
  await refreshCliPaths();
  if (cliSelections.claude?.error) throw new Error(cliSelections.claude.error);
  const invokedAt = Date.now();
  const filesDir = ensureGroupFilesDir(group.id);
  const previous = previousUsage(group, agent.id, agentState.sessionId);
  const claudeEffort = effort;
  const sessionId = agentState.sessionId || crypto.randomUUID();

  const args = [
    '-p',
    '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', model || agent.defaultModel || modelIds(agent.models)[0],
    '--permission-mode', 'acceptEdits',
    // 每次 -p 都是新进程，刘海里点「总是允许」不会留到下一条；Notion 只读工具在这里直接放行
    '--allowedTools', CLAUDE_NOTION_READ_TOOLS.join(','),
    '--add-dir', filesDir
  ];

  if (claudeEffort) args.push('--effort', claudeEffort);

  // Override Claude Code's built-in software engineering system prompt when cleanPrompt is enabled
  if (agent.cleanPrompt !== false) {
    args.push('--system-prompt', buildCleanSystemInstructions(group, agent));
  }

  for (const sDir of skillDirs) {
    args.push('--add-dir', sDir);
  }

  if (agentState.sessionId) {
    args.push('-r', agentState.sessionId);
  } else {
    args.push('--session-id', sessionId);
  }
  args.push('--input-format', 'text');

  // claude.ai 的 Notion 连接在后台进行，默认不等它：每个 -p 都是新进程，常常开答时还没连上、工具整组消失。
  // 这里让它等连上再开答，最多等 20 秒（实测约多 3 秒）
  const diagnostics = beginConnectorDiagnostics();
  let execution, connectorWarning;
  try {
    execution = await runSpawn(CLI_PATHS.claude, [...args, ...diagnostics.args], {
      cwd: filesDir,
      input: promptText,
      publicProgress: createPublicProgress('claude', publishProgress),
      env: { MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '20000', CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' }
    });
  } catch (error) {
    error.sessionId = recoverCliSession(error.stdout, 'cli-claude', agentState.sessionId);
    throw error;
  } finally {
    connectorWarning = diagnostics.finish();
    // Separate system notice, excluded from AI context. Do not block normal work
    // or infer an unconfigured account from an upstream directory fetch failure.
    if (connectorWarning) pushSystemNote(group, `连接诊断（@${agent.handle}）：${connectorWarning}`);
  }
  const { code, stdout, stderr } = execution;
  const rawOut = stdout.trim();

  if (!rawOut && code !== 0) {
    const errText = (stderr || stdout).trim();
    if (/login|auth|not logged in/i.test(errText)) {
      throw new Error(`Claude CLI 尚未登录，请点右上角「🔑 API / 提示词」中的 Claude 终端登录完成授权。`);
    }
    throw new Error(`Claude CLI 调用失败 (code ${code}): ${errText.slice(-300)}`);
  }

  let parsed;
  try { parsed = claudeResult(rawOut); } catch (error) { throw Object.assign(error, { stdout: rawOut, sessionId: recoverCliSession(rawOut, 'cli-claude', agentState.sessionId) }); }
  if (code !== 0) throw Object.assign(new Error(`Claude CLI 调用失败 (code ${code}): ${(parsed.result || stderr).slice(-300)}`), { stdout, sessionId: parsed.session_id || recoverCliSession(stdout, 'cli-claude', agentState.sessionId) });
  let reply = '';
  let detectedSession = sessionId;
  let inputTokens = estimateTokens(promptText);
  let cachedTokens = 0;
  let outputTokens = 0;
  let privateToolTokens = 0;
  let exactCostUsd;
  let sessionCostUsd;
  const privateToolCalls = [];

  reply = (parsed.result || '').trim() || '(已完成操作)';
  if (parsed.session_id) detectedSession = parsed.session_id;
  if (typeof parsed.total_cost_usd === 'number') {
    sessionCostUsd = parsed.total_cost_usd;
    exactCostUsd = Math.max(0, sessionCostUsd - (agentState.claudeTotalCostUsd ?? previous.sessionCostUsd ?? 0));
    agentState.claudeTotalCostUsd = sessionCostUsd;
  }
  if (parsed.usage) {
    const u = parsed.usage;
    cachedTokens = (u.cache_read_input_tokens || 0);
    inputTokens = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + cachedTokens;
    const totalOut = u.output_tokens ?? 0;
    outputTokens = estimateTokens(reply);
    privateToolTokens = Math.max(0, totalOut - outputTokens);
  }
  if (parsed.num_turns > 1) {
    privateToolCalls.push({
      type: '内置工具/多步思考',
      summary: `执行了 ${parsed.num_turns - 1} 轮内部工具/推理步骤（仅存于 Claude 个人会话）`,
      tokens: privateToolTokens || 200
    });
  }

  const contextTokens = readClaudeContexts(detectedSession, filesDir).findLast(row => Date.parse(row.timestamp) >= invokedAt)?.contextTokens ?? null;
  return {
    reply: reply || '(已完成操作)',
    sessionId: detectedSession,
    usage: {
      inputTokens,
      cachedTokens,
      outputTokens: outputTokens || estimateTokens(reply),
      privateToolTokens,
      privateToolCalls,
      exactCostUsd,
      sessionCostUsd,
      billableOutputTokens: parsed.usage?.output_tokens ?? null,
      measurement: parsed.usage ? 'exact' : 'unknown',
      cacheKnown: Boolean(parsed.usage),
      contextTokens,
      contextDeltaTokens: contextTokens == null || (agentState.sessionId && previous.contextTokens == null)
        ? null : contextTokens - (previous.contextTokens || 0)
    }
  };
}

// Execute Gemini / Antigravity (`agy` CLI primary, supporting Gemini 4 Argon, Claude Opus 5.5, Sonnet 5.5, GPT-OSS 120B)
async function invokeGeminiCli({ group, agent, agentState, model, effort, promptText, skillDirs = [], publishProgress }) {
  const filesDir = ensureGroupFilesDir(group.id);
  const fullInput = agent.cleanPrompt !== false && !agentState.sessionId
    ? `${buildCleanSystemInstructions(group, agent)}\n\n${promptText}`
    : promptText;

  const chosenModel = model || agent.defaultModel || modelIds(agent.models)[0];
  // 档位已由 effectiveEffort 按型号筛过（agy 1.5.14 收 low|medium|high|xhigh|max），这里只挡非法值
  const chosenEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : 'high';

  // Primary path: Gemini.app 自带的 agy（Antigravity CLI），找不到再退回单独装的 gemini 命令行
  if (fs.existsSync(CLI_PATHS.agy)) {
    const args = [
      // agy 1.5.8 起空 -p 不再读文本标准输入，改用 stream-json 输入（每行一条 {event:'user', message:{content}}）
      '-p', '', '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--model', chosenModel,
      '--effort', chosenEffort,
      '--dangerously-skip-permissions',
      '--add-dir', filesDir
    ];
    for (const sDir of skillDirs) {
      args.push('--add-dir', sDir);
    }
    if (agentState.sessionId && !String(agentState.sessionId).startsWith('gemini_')) {
      args.push('--conversation', agentState.sessionId);
    }

    let execution;
    try {
      execution = await runSpawn(CLI_PATHS.agy, args, { cwd: filesDir, input: JSON.stringify({ event: 'user', message: { content: fullInput } }) + '\n', publicProgress: createPublicProgress('agy', publishProgress),
        failureWatch: (pid, fail) => watchAgyLog({
          pid, logDir: AGY_LOG_DIR, startedAt: Date.now(),
          onFatal: message => fail(`Gemini 服务端报错：${message}（agy 报错后没有退出，已自动结束本轮；详情见 ~/.gemini/antigravity-cli/log/）`)
        }) });
    } catch (error) {
      error.sessionId = recoverCliSession(error.stdout, 'cli-gemini', agentState.sessionId);
      throw error;
    }
    const { code, stdout, stderr } = execution;
    let detectedConvId = agentState.sessionId;
    let reply = '';
    let streamedText = '';
    let exactUsage = null;
    const privateToolCalls = [];

    for (const line of stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) continue;
      try {
        const evt = JSON.parse(trimmed);
        if (evt.conversation_id) detectedConvId = evt.conversation_id;
        if (evt.step_update) {
          const su = evt.step_update;
          if (su.conversation_id) detectedConvId = su.conversation_id;
          if (su.step_type === 'agent_response' && su.text_delta) {
            streamedText += su.text_delta;
          } else if (su.step_type && su.step_type !== 'user_input' && su.step_type !== 'agent_response' && su.state === 'DONE') {
            privateToolCalls.push({
              type: `agy:${su.step_type}`,
              summary: `执行内部步骤 ${su.step_type}（仅占个人会话）`,
              tokens: 150
            });
          }
          if (su.usage) exactUsage = su.usage;
        }
        if (evt.event === 'result' && evt.result) {
          if (evt.result.conversation_id) detectedConvId = evt.result.conversation_id;
          if (evt.result.response) reply = evt.result.response.trim();
          if (evt.result.usage) exactUsage = evt.result.usage;
        }
      } catch {}
    }

    if (!reply) reply = streamedText.trim();
    if (code !== 0) {
      throw Object.assign(new Error(`Antigravity (agy) CLI 调用失败 (code ${code}): ${(stderr || stdout).slice(-350)}`), { stdout, sessionId: detectedConvId });
    }
    // 正文里出现字面 <thought> 时 agy 会吞掉后半段，从它的会话库捞回完整回答
    const recovered = await recoverTruncatedReply({ conversationsDir: AGY_CONVERSATIONS_DIR, conversationId: detectedConvId, reply });
    if (recovered) {
      console.warn(`[agy] 回复被截断（${reply.length} 字），已从会话库捞回 ${recovered.length} 字`);
      reply = recovered;
    }

    const finalReply = reply || '(已完成操作)';
    const replyTokens = estimateTokens(finalReply);
    // agy 的用量是会话累计值，减去同一会话上一轮的累计才是这一轮
    const sessionTotals = agyTotals(exactUsage);
    const turn = sessionTotals ? agyTurnUsage(sessionTotals, previousAgyTotals(group, agent.id, detectedConvId)) : null;
    const inputTokens = turn ? turn.inputTokens : null;
    const cachedTokens = turn ? turn.cachedTokens : 0;
    const thinkingTokens = turn ? turn.thinkingTokens : 0;
    if (thinkingTokens > 0) {
      privateToolCalls.push({
        type: '内部思考链',
        summary: `${chosenModel} 内部推理思考（不占群聊公共上下文）`,
        tokens: thinkingTokens
      });
    }
    const toolTokensSum = privateToolCalls.reduce((s, t) => s + (t.tokens || 0), 0);

    return {
      reply: finalReply,
      sessionId: detectedConvId || ('agy_' + Date.now().toString(36)),
      usage: {
        inputTokens,
        cachedTokens,
        outputTokens: turn ? turn.outputTokens : null,
        privateToolTokens: toolTokensSum,
        billableOutputTokens: turn ? turn.outputTokens + thinkingTokens : null,
        measurement: turn ? 'exact' : 'unknown', contextTokens: null,
        cacheKnown: Boolean(turn),
        ...(sessionTotals ? { sessionTotals } : {}),
        privateToolCalls
      }
    };
  }

  // Fallback path: standalone ~/.local/bin/gemini CLI
  const args = [
    '-m', chosenModel,
    '--approval-mode', 'auto_edit',
    '-p', ''
  ];
  const { code, stdout, stderr } = await runSpawn(CLI_PATHS.gemini, args, { cwd: filesDir, input: fullInput });
  const reply = stdout.trim();
  if (!reply && code !== 0) {
    throw new Error(`Gemini CLI 调用失败 (code ${code}): ${(stderr || stdout).slice(-300)}`);
  }
  const finalReply = reply || '(已完成操作)';
  return {
    reply: finalReply,
    sessionId: agentState.sessionId || ('gemini_' + Date.now().toString(36)),
    usage: {
      inputTokens: null, cachedTokens: null, outputTokens: null,
      measurement: 'unknown', contextTokens: null,
      privateToolTokens: 0,
      billableOutputTokens: null,
      cacheKnown: false,
      privateToolCalls: []
    }
  };
}

// ---------- Notion 读取（给 API 通道用：搜索、读页面、自动读消息里的链接） ----------
const NOTION_VERSION = '2022-06-28';
const NOTION_PAGE_CHAR_LIMIT = 30000;

function getNotionToken() {
  if (notionTokenContext.getStore()) return notionTokenContext.getStore();
  if (TEST_MODE) return '';
  if (state?.notionToken) return state.notionToken;
  if (process.env.NOTION_TOKEN) return process.env.NOTION_TOKEN;
  const g = (state?.groups || []).find(x => x.notionConfig?.token);
  return g ? g.notionConfig.token : '';
}

function normalizeNotionId(raw = '') {
  const s = String(raw).trim();
  const dashed = s.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
  if (dashed) return dashed[0].replace(/-/g, '').toLowerCase();
  let pathPart = s;
  try {
    const u = new URL(s);
    const p = u.searchParams.get('p');
    if (p && /^[a-f0-9]{32}$/i.test(p)) return p.toLowerCase();
    pathPart = u.pathname; // 去掉 ?v= 这类视图 ID
  } catch { /* 不是网址 */ }
  const all = pathPart.match(/[a-f0-9]{32}/gi);
  return all ? all[all.length - 1].toLowerCase() : '';
}

// 从一段文字里找出 Notion 链接对应的页面 ID（最多 3 个）
function extractNotionIdsFromText(text = '') {
  const urls = String(text).match(/https?:\/\/[^\s)<>"'，。]+/gi) || [];
  const ids = [];
  for (const u of urls) {
    let host;
    try { host = new URL(u).hostname.toLowerCase(); } catch { continue; }
    if (!(host === 'app.notion.com' || /^(?:[a-z0-9-]+\.)*notion\.(?:so|site)$/.test(host))) continue;
    const id = normalizeNotionId(u);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.slice(0, 3);
}

async function notionRequest(method, pathName, body, version = NOTION_VERSION) {
  const signal = runContext.getStore();
  signal?.throwIfAborted();
  const token = getNotionToken();
  if (!token) throw new Error('还没填 Notion 集成密钥（设置 → Notion）');
  const resp = await requestText(`https://api.notion.com/v1${pathName}`, {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Notion-Version': version,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined,
    // 已发出的写入等结果回来，保留写入记录和撤回入口；取消后不再发起新写入。
    signal: method === 'GET' || /\/(search|query)$/.test(pathName) ? signal : undefined
  }, 'tool');
  if (!resp.ok) {
    const txt = resp.text;
    if (resp.status === 401) throw new Error('Notion 密钥无效或已失效');
    if (resp.status === 404) throw new Error('找不到这个页面：可能还没把它授权给集成（页面右上角 ⋯ → 连接 → 选你的集成）');
    if (resp.status === 403) throw new Error('集成没有这项权限：到 notion.so/profile/integrations 打开你的集成，勾上「读取内容」「更新内容」「插入内容」');
    throw new Error(`Notion 请求失败 (HTTP ${resp.status}): ${txt.slice(0, 200)}`);
  }
  return JSON.parse(resp.text);
}

function notionPlain(rich = []) {
  return (rich || []).map(r => r.plain_text || '').join('');
}

function notionTitleOf(obj = {}) {
  if (Array.isArray(obj.title)) return notionPlain(obj.title) || '(无标题)';
  for (const v of Object.values(obj.properties || {})) {
    if (v?.type === 'title') return notionPlain(v.title) || '(无标题)';
  }
  return '(无标题)';
}

function notionPropToText(p = {}) {
  switch (p.type) {
    case 'title': return notionPlain(p.title);
    case 'rich_text': return notionPlain(p.rich_text);
    case 'select': return p.select?.name || '';
    case 'status': return p.status?.name || '';
    case 'multi_select': return (p.multi_select || []).map(x => x.name).join('、');
    case 'number': return p.number ?? '';
    case 'checkbox': return p.checkbox ? '是' : '否';
    case 'date': return p.date?.start || '';
    case 'url': return p.url || '';
    default: return '';
  }
}

function notionBlockLine(blk) {
  const t = blk.type;
  const d = blk[t] || {};
  const text = notionPlain(d.rich_text);
  switch (t) {
    case 'heading_1': return `# ${text}`;
    case 'heading_2': return `## ${text}`;
    case 'heading_3': return `### ${text}`;
    case 'bulleted_list_item': return `- ${text}`;
    case 'numbered_list_item': return `1. ${text}`;
    case 'to_do': return `- [${d.checked ? 'x' : ' '}] ${text}`;
    case 'toggle': return `▸ ${text}`;
    case 'quote': return `> ${text}`;
    case 'callout': return `> ${d.icon?.emoji ? d.icon.emoji + ' ' : ''}${text}`;
    case 'code': return `\`\`\`${d.language || ''}\n${text}\n\`\`\``;
    case 'divider': return '---';
    case 'child_page': return `[子页面] ${d.title || '(无标题)'}（id: ${blk.id.replace(/-/g, '')}）`;
    case 'child_database': return `[子数据库] ${d.title || '(无标题)'}（id: ${blk.id.replace(/-/g, '')}）`;
    case 'table_row': return `| ${(d.cells || []).map(c => notionPlain(c)).join(' | ')} |`;
    case 'bookmark': case 'link_preview': case 'embed': return d.url ? `[链接] ${d.url}` : '';
    case 'image': case 'file': case 'pdf': case 'video': return `[${t}] ${notionPlain(d.caption)}`;
    case 'equation': return d.expression ? `$${d.expression}$` : '';
    default: return text;
  }
}

async function notionBlocksToMarkdown(blockId, depth, budget, out) {
  let cursor;
  do {
    if (budget.requests-- <= 0 || budget.chars <= 0) { budget.truncated = true; return; }
    const qs = `?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`;
    const data = await notionRequest('GET', `/blocks/${blockId}/children${qs}`);
    for (const blk of data.results || []) {
      const line = notionBlockLine(blk);
      if (line) {
        const s = '  '.repeat(depth) + line;
        out.push(s);
        budget.chars -= s.length;
      }
      const skipKids = ['child_page', 'child_database'].includes(blk.type);
      if (blk.has_children && !skipKids && depth < 3) {
        await notionBlocksToMarkdown(blk.id, depth + 1, budget, out);
      }
      if (budget.chars <= 0) { budget.truncated = true; return; }
    }
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
}

async function notionSearch(query = '') {
  const data = await notionRequest('POST', '/search', { query: String(query || ''), page_size: 10 });
  const items = (data.results || []).map(r => ({
    type: r.object === 'database' ? '数据库' : '页面',
    title: notionTitleOf(r),
    id: r.id.replace(/-/g, ''),
    url: r.url,
    lastEdited: r.last_edited_time
  }));
  if (!items.length) return { items, text: `没搜到「${query}」。如果页面确实存在，可能还没授权给集成。` };
  return {
    items,
    text: items.map((x, i) => `${i + 1}. [${x.type}] ${x.title}（id: ${x.id}，最后编辑 ${x.lastEdited?.slice(0, 10) || '?'}）`).join('\n')
  };
}

function notionPageProps(page) {
  return Object.entries(page.properties || {})
    .filter(([, v]) => v.type !== 'title')
    .map(([k, v]) => [k, notionPropToText(v)])
    .filter(([, v]) => v !== '' && v !== null)
    .map(([k, v]) => `${k}: ${v}`);
}

// 给能写 Notion 的通道读：返回 Notion 的 Markdown 原文，和 notion_edit 匹配的是同一份。
// notionFetch 是按块拼的（表格行带缩进、没有分隔行和空行、粗体不带标记），照它复制原文常常匹配不上。
async function notionFetchForEdit(idOrUrl = '') {
  const id = normalizeNotionId(idOrUrl);
  if (!id) throw new Error('看不出这是哪个 Notion 页面，请给链接或 32 位 ID');
  let page, md;
  try {
    page = await notionRequest('GET', `/pages/${id}`);
    md = await notionGetMarkdown(id);
  } catch {
    // 数据库没有 Markdown 接口，退回普通读取
    return notionFetch(id);
  }
  const title = notionTitleOf(page);
  const props = notionPageProps(page);
  let text = `# ${title}\n${props.length ? props.join('\n') + '\n' : ''}\n${md.markdown || ''}`;
  if (md.truncated) text += '\n\n（页面太长，Notion 只返回了前面一部分）';
  return { title, text };
}

async function notionFetch(idOrUrl = '') {
  const id = normalizeNotionId(idOrUrl);
  if (!id) throw new Error('看不出这是哪个 Notion 页面，请给链接或 32 位 ID');
  let page = null;
  try {
    page = await notionRequest('GET', `/pages/${id}`);
  } catch (e) {
    // 可能是数据库
    let db;
    try { db = await notionRequest('GET', `/databases/${id}`); } catch { throw e; }
    const rows = await notionRequest('POST', `/databases/${id}/query`, { page_size: 50 });
    const lines = (rows.results || []).map(r => {
      const props = Object.entries(r.properties || {})
        .filter(([, v]) => v.type !== 'title')
        .map(([k, v]) => [k, notionPropToText(v)])
        .filter(([, v]) => v !== '' && v !== null)
        .slice(0, 5)
        .map(([k, v]) => `${k}: ${v}`).join('；');
      return `- ${notionTitleOf(r)}（id: ${r.id.replace(/-/g, '')}）${props ? ' ' + props : ''}`;
    });
    const title = notionTitleOf(db);
    return { title, text: `# ${title}（数据库，共列出 ${lines.length} 条${rows.has_more ? '，还有更多' : ''}）\n\n${lines.join('\n')}` };
  }
  const title = notionTitleOf(page);
  const props = notionPageProps(page);
  const md = await notionGetMarkdown(id);
  let text = `# ${title}\n${props.length ? props.join('\n') + '\n' : ''}\n${md.markdown}`;
  if (!md.complete) text += '\n\n（Notion 返回内容不完整或含未知块；不能据此声称已读完整页）';
  return { title, text, complete: md.complete };

}

const NOTION_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'notion_search',
      description: '按关键词搜索用户 Notion 里的页面和数据库，返回标题和 id。',
      parameters: { type: 'object', properties: { query: { type: 'string', description: '搜索关键词，留空列出最近的页面' } }, required: ['query'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'notion_fetch',
      description: '读取一个 Notion 页面或数据库的完整内容（转成 Markdown）。参数是页面 id 或链接。',
      parameters: { type: 'object', properties: { id: { type: 'string', description: '页面 id（32 位）或 Notion 链接' } }, required: ['id'] }
    }
  }
];

async function runNotionTool(name, argsJson, ctx = null) {
  runContext.getStore()?.throwIfAborted();
  let args = {};
  try { args = JSON.parse(argsJson || '{}'); } catch { /* 模型给的参数不是 JSON */ }
  try {
    if (NOTION_WRITE_TOOL_NAMES.has(name)) {
      if (!ctx?.canWrite) return { ok: false, text: '你没有 Notion 写入权限', summary: `${name}：没有写入权限` };
      return await runNotionWriteTool(name, args, ctx);
    }
    if (name === 'notion_search') {
      const r = await notionSearch(args.query || '');
      return { ok: true, text: r.text, summary: `搜索「${args.query || ''}」→ ${r.items.length} 条` };
    }
    if (name === 'notion_fetch') {
      const r = await (ctx?.canWrite ? notionFetchForEdit : notionFetch)(args.id || args.url || '');
      return { ok: true, text: r.text, summary: `读取《${r.title}》` };
    }
    return { ok: false, text: `没有这个工具：${name}`, summary: `未知工具 ${name}` };
  } catch (e) {
    return { ok: false, text: `出错：${e.message}`, summary: `${name} 出错：${e.message}` };
  }
}

// ---------- Notion 写入（只给 ChatGPT-API）：建页、追加、改字删字、整页重写；写前在网页审批，写完可一键撤回 ----------
// 用 Notion 2026-03-11 的 Markdown 接口，格式（标题、列表、引用、加粗）直接保留
const NOTION_WRITE_VERSION = '2026-03-11';
const NOTION_WRITE_AGENT_IDS = ['chatgpt-api'];
const notionApprovals = new Map(); // id -> 等你点的写入请求（只在内存里，重启就没了）

function notionWriteSettings() {
  if (!state.notionWrite || typeof state.notionWrite !== 'object') state.notionWrite = { confirm: true };
  if (typeof state.notionWrite.confirm !== 'boolean') state.notionWrite.confirm = true;
  return state.notionWrite;
}

const NOTION_WRITE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'notion_create_page',
      description: '在一个 Notion 页面下新建子页面，内容用 Markdown 写。只在用户明确要求写进 Notion 时用。',
      parameters: {
        type: 'object',
        properties: {
          parent_id: { type: 'string', description: '父页面 id（32 位）或链接' },
          title: { type: 'string', description: '新页面标题' },
          markdown: { type: 'string', description: '页面正文（Markdown），不用再写一级标题' }
        },
        required: ['parent_id', 'title', 'markdown']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'notion_append',
      description: '在一个 Notion 页面末尾追加内容（Markdown）。',
      parameters: {
        type: 'object',
        properties: {
          page_id: { type: 'string', description: '页面 id 或链接' },
          markdown: { type: 'string', description: '要追加的内容（Markdown）' }
        },
        required: ['page_id', 'markdown']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'notion_edit',
      description: '修改 Notion 页面里的文字：按「原文 → 新文」替换，新文留空就是删掉这段。原文要从 notion_fetch 读到的内容里原样复制（空行、转义符、<b> 这类标记都算），够长才能唯一定位。一次最多 100 处。',
      parameters: {
        type: 'object',
        properties: {
          page_id: { type: 'string', description: '页面 id 或链接' },
          edits: {
            type: 'array',
            description: '要做的替换',
            items: {
              type: 'object',
              properties: {
                old_str: { type: 'string', description: '页面里现有的原文' },
                new_str: { type: 'string', description: '换成的新文；留空表示删除' },
                replace_all: { type: 'boolean', description: '原文出现多次时是否全部替换，默认否' }
              },
              required: ['old_str', 'new_str']
            }
          }
        },
        required: ['page_id', 'edits']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'notion_replace_page',
      description: '用新内容覆盖整个 Notion 页面正文。只在用户明确要求「整页重写」时用，平时改几处用 notion_edit。不会删除子页面和子数据库。',
      parameters: {
        type: 'object',
        properties: {
          page_id: { type: 'string', description: '页面 id 或链接' },
          markdown: { type: 'string', description: '整页新内容（Markdown）' }
        },
        required: ['page_id', 'markdown']
      }
    }
  }
];
const NOTION_WRITE_TOOL_NAMES = new Set(NOTION_WRITE_TOOLS.map(t => t.function.name));

async function notionGetMarkdown(pageId) {
  return readCompleteMarkdown(notionRequest, pageId, NOTION_WRITE_VERSION);
}

async function notionPatchMarkdown(pageId, type, payload) {
  return notionRequest('PATCH', `/pages/${pageId}/markdown`, { markdown_version: 'v2', type, [type]: payload }, NOTION_WRITE_VERSION);
}

function notionUndoDir(groupId) {
  const dir = path.join(path.dirname(ensureGroupFilesDir(groupId)), 'notion_undo');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Every remote write gets a durable, visible receipt BEFORE the request. If the
// process exits mid-turn, its system floor survives and warns against retrying.
function saveNotionReceipt(group, record, backup) {
  if (!state.groups.includes(group)) throw new Error('群聊已失效，停止 Notion 操作');
  let backupError;
  try { atomicWrite(path.join(notionUndoDir(group.id), record.id + '.json'), JSON.stringify({ ...backup, receipt: record, groupId: group.id })); }
  catch (error) {
    backupError = error;
    record.undoable = false;
    record.uncertain = true;
    record.notSent = backup.status === 'pending';
    record.undoNote = record.notSent ? '写入前备份失败，请求尚未发送到 Notion' : '回执备份失败，远端可能已执行；请核对页面，不要重复提交';
  }
  let message = group.messages.find(m => m.meta?.notionReceipt === record.id);
  if (!message) {
    message = { id: 'msg_' + crypto.randomUUID(), seq: group.nextSeq++, role: 'system', senderName: 'Notion', ignored: true, createdAt: record.at, meta: { notionReceipt: record.id, notionWrites: [record] } };
    group.messages.push(message);
  }
  message.meta.notionWrites = [record];
  message.content = `${record.label}《${record.title}》：${record.notSent ? '写入前备份失败，未发送到 Notion' : record.uncertain ? '结果未确认，请核对远端，不要重复提交' : record.unchanged ? '页面未改变' : '已记录写入结果'}`;
  saveState(state);
  if (backupError) throw new Error(`Notion 回执备份失败：${backupError.message}；操作记录已保留，请核对远端`);
}

// Move live receipts onto the final response in the same state commit. A crash
// before this commit leaves the standalone receipt, never an invisible write.
function attachNotionReceipts(group, records) {
  const ids = new Set((records || []).map(r => r.id));
  group.messages = group.messages.filter(m => !ids.has(m.meta?.notionReceipt));
}

function notionPageUrl(page, id) {
  return page?.url || `https://www.notion.so/${String(id).replace(/-/g, '')}`;
}

// 等你在网页上点「允许 / 拒绝」，或立即叫停本轮。
function requestNotionApproval(group, agent, info) {
  const signal = runContext.getStore();
  signal?.throwIfAborted();
  markActivity('approval');
  return new Promise(resolve => {
    const id = 'nap_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const item = {
      id, groupId: group.id, agentId: agent.id, agentHandle: agent.handle,
      ...info, createdAt: Date.now()
    };
    const onAbort = () => item.resolve('cancel');
    item.resolve = verdict => {
      signal?.removeEventListener('abort', onAbort);
      notionApprovals.delete(id);
      resolve(verdict);
    };
    notionApprovals.set(id, item);
    signal?.addEventListener('abort', onAbort, { once: true });
    const body = `${info.label}《${info.title}》，等你在群聊里点允许`;
    broadcastEvent({ type: 'notion-approval', groupId: group.id, groupName: group.name, title: `@${agent.handle} 想写 Notion`, body });
    if (!eventClients.size && notifySettings().enabled) macNotify(`@${agent.handle} 想写 Notion`, body, notifySettings().sound);
  }).then(verdict => { markActivity('tool'); return verdict; });
}

function publicApprovals(groupId) {
  return [...notionApprovals.values()].filter(a => a.groupId === groupId).map(a => ({
    id: a.id, agentId: a.agentId, agentHandle: a.agentHandle, kind: a.kind, label: a.label,
    title: a.title, url: a.url, preview: a.preview, edits: a.edits, danger: Boolean(a.danger),
    undoable: a.undoable, undoNote: a.undoNote || '', createdAt: a.createdAt
  }));
}

// ctx: { group, agent, writes }，writes 收集这一轮的写入，用来留痕和撤回
async function runNotionWriteTool(name, args, ctx) {
  return performNotionWriteTool(name, args, ctx);
}

async function performNotionWriteTool(name, args, ctx) {
  const { group, agent, writes } = ctx;
  const kindLabel = { notion_create_page: '新建子页面', notion_append: '追加到末尾', notion_edit: '改字 / 删字', notion_replace_page: '整页重写' }[name];
  const targetRaw = name === 'notion_create_page' ? (args.parent_id || args.parent || '') : (args.page_id || args.id || args.url || '');
  const pageId = normalizeNotionId(targetRaw);
  if (!pageId) return { ok: false, text: '看不出要写哪个 Notion 页面，请给页面链接或 32 位 id', summary: `${kindLabel}：没给页面` };

  // 目标页面（新建时是父页面）的标题
  const page = await notionRequest('GET', `/pages/${pageId}`);
  const pageTitle = notionTitleOf(page) || '无标题';

  let before = null, undoable = true, undoNote = '', preview = '', edits = null, danger = false;
  if (name === 'notion_create_page') {
    const title = String(args.title || '').trim();
    const md = String(args.markdown || '');
    if (!title) return { ok: false, text: '新页面要有标题', summary: '新建子页面：没给标题' };
    preview = `# ${title}\n\n${md}`;
    undoNote = '撤回会把新页面移进 Notion 回收站';
  } else {
    before = await notionGetMarkdown(pageId);
    requireCompleteMarkdown(before);
    if (before.truncated || (before.unknown_block_ids || []).length) {
      undoable = false;
      undoNote = '这个页面太长或含有无法还原的块，写入后不能一键撤回';
    }
    if (name === 'notion_append') {
      preview = String(args.markdown || '');
      if (!preview.trim()) return { ok: false, text: '追加内容是空的', summary: '追加：内容为空' };
    } else if (name === 'notion_edit') {
      edits = (Array.isArray(args.edits) ? args.edits : [])
        .map(e => ({ old_str: String(e?.old_str || ''), new_str: String(e?.new_str ?? ''), replace_all: Boolean(e?.replace_all) }))
        .filter(e => e.old_str);
      if (!edits.length) return { ok: false, text: 'edits 里没有有效的原文', summary: '改字：没给原文' };
      if (edits.length > 100) return { ok: false, text: '一次最多改 100 处，请分几次', summary: '改字：超过 100 处' };
    } else if (name === 'notion_replace_page') {
      preview = String(args.markdown || '');
      danger = true;
      if (!preview.trim()) return { ok: false, text: '整页重写的内容是空的；要清空页面请让用户自己在 Notion 里操作', summary: '整页重写：内容为空' };
    }
  }

  const label = name === 'notion_create_page' ? `在《${pageTitle}》下新建子页面` : kindLabel;
  const displayTitle = name === 'notion_create_page' ? String(args.title).trim() : pageTitle;
  if (notionWriteSettings().confirm) {
    const verdict = await requestNotionApproval(group, agent, {
      kind: name, label, title: displayTitle, url: notionPageUrl(page, pageId),
      preview: preview.length > 6000 ? preview.slice(0, 6000) + '\n…（后面还有，共 ' + preview.length + ' 字）' : preview,
      edits: edits ? edits.slice(0, 30) : null, danger, undoable, undoNote
    });
    if (verdict !== 'approve') {
      const why = verdict === 'cancel' ? '用户已叫停' : '用户拒绝了';
      return { ok: false, text: `这次写入没有执行：${why}。不要声称已经写入。`, summary: `${label}《${displayTitle}》：${why}` };
    }
  }

  return withNotionPageLease(pageId, async () => {
    if (before) {
      const latest = await notionGetMarkdown(pageId);
      requireCompleteMarkdown(latest);
      if (latest.markdown !== before.markdown) return { ok: false, text: '等待确认期间页面已被修改，本次未写入。请重新读取并核对变更。', summary: '页面已变化，未写入' };
    }
    const attemptId = 'nw_' + crypto.randomUUID();
    const receipt = { id: attemptId, agentId: agent.id, apiTurnId: ctx.apiTurnId, toolCallId: ctx.toolCallId, kind: name, label: kindLabel, pageId, title: displayTitle, url: notionPageUrl(page, pageId), undoable: false, uncertain: true, undoNote: '远端结果未确认，请先核对 Notion，不要直接重试', undone: false, at: new Date().toISOString() };
    const receiptBackup = { before: before?.markdown ?? null, after: null, status: 'pending' };
    saveNotionReceipt(group, receipt, receiptBackup);
    writes.push(receipt);
    let resultPageId = pageId, resultUrl = notionPageUrl(page, pageId), after = null, warnings = [], readbackComplete = false;
    try {
    if (name === 'notion_create_page') {
      const created = await notionRequest('POST', '/pages', {
        parent: { page_id: pageId },
        properties: { title: { title: [{ type: 'text', text: { content: String(args.title).trim().slice(0, 2000) } }] } },
        markdown: String(args.markdown || ''),
        markdown_version: 'v2'
      }, NOTION_WRITE_VERSION);
      resultPageId = String(created.id || '').replace(/-/g, '');
      resultUrl = notionPageUrl(created, resultPageId);
      Object.assign(receipt, { pageId: resultPageId, url: resultUrl, undoable: true, uncertain: false, undoNote: '新页面已创建；撤回会移入回收站' });
      saveNotionReceipt(group, receipt, { ...receiptBackup, status: 'created' });
    } else {
      let r;
      if (name === 'notion_append') {
        r = await notionPatchMarkdown(pageId, 'insert_content', { content: String(args.markdown), position: { type: 'end' } });
      } else if (name === 'notion_edit') {
        r = await notionPatchMarkdown(pageId, 'update_content', {
          content_updates: edits.map(e => ({ old_str: e.old_str, new_str: e.new_str, replace_all_matches: e.replace_all })),
          allow_deleting_content: false
        });
      } else {
        r = await notionPatchMarkdown(pageId, 'replace_content', { new_str: String(args.markdown), allow_deleting_content: false });
      }
      after = r?.markdown ?? null;
      warnings = (r?.warnings || []).map(w => w.message || w.code).filter(Boolean);
    }

    } catch (error) {
      Object.assign(receipt, { pageId: resultPageId, url: resultUrl, uncertain: true });
      saveNotionReceipt(group, receipt, { ...receiptBackup, status: 'uncertain' });
      throw new Error(`${error.message}；写入结果不确定，请先核对远端页面，不要重复提交`);
    }
    let verifyNote = '';
    try {
      const verified = await runContext.run(undefined, () => notionGetMarkdown(resultPageId));
      after = verified.markdown;
      readbackComplete = Boolean(verified.complete);
      if (!readbackComplete) {
        if (name === 'notion_create_page') {
          verifyNote = '新页面已创建（读回内容不完整），撤回时会提示确认后再移入回收站';
        } else {
          undoable = false; undoNote = '写入完成，但返回内容不完整，不能安全一键撤回';
        }
      }
    } catch (error) {
      if (name === 'notion_create_page') {
        verifyNote = `新页面已创建（读回核对失败：${error.message}），撤回时会提示确认后再移入回收站`;
      } else {
        undoable = false; undoNote = `写入已返回，但核对结果失败：${error.message}`;
      }
    }

    // 全部没匹配上时页面没变，不留写入记录和撤回按钮
    const changed = name === 'notion_create_page' || !(before && after !== null && after === before.markdown);
    const finalNote = changed ? (undoable ? verifyNote : undoNote) : '页面未改变，无需撤回';
    Object.assign(receipt, {
      pageId: resultPageId, url: resultUrl, uncertain: false, unchanged: !changed,
      undoable: changed && undoable, undoNote: finalNote,
    });
    saveNotionReceipt(group, receipt, { before: before?.markdown ?? null, after, status: changed ? 'completed' : 'unchanged' });

    const failed = name === 'notion_edit' ? warnings.filter(w => /no matches|multiple matches/i.test(w)) : [];
    const otherWarnings = warnings.filter(w => !failed.includes(w));
    let head = `已${kindLabel}：《${displayTitle}》 ${resultUrl}`;
    if (failed.length) {
      const total = edits.length;
      head = changed
        ? `部分失败：《${displayTitle}》共 ${total} 处，成功 ${total - failed.length} 处，失败 ${failed.length} 处。改成的不用重做，只补失败项。 ${resultUrl}`
        : `没有改成：《${displayTitle}》共 ${total} 处全部失败，页面没变。 ${resultUrl}`;
      head += `\n失败项：\n- ${failed.join('\n- ')}`;
    }
    const warnText = otherWarnings.length ? `\nNotion 提示：${otherWarnings.join('；')}` : '';
    const pageText = after && undoable && readbackComplete ? `\n\n写入后的页面全文（Notion 原文，可直接用来核对和继续改）：\n${after}` : '';
    return {
      ok: true,
      text: `${head}${warnText}${finalNote ? '\n' + finalNote : ''}${pageText}`,
      summary: `${label}《${displayTitle}》${failed.length ? `（${failed.length} 处失败）` : otherWarnings.length ? '（有提示）' : ''}`
    };
  });
}

// 撤回一条消息里的全部 Notion 写入（倒序）；页面之后又被改过时先要你确认
async function undoNotionWrites(group, msg, force) {
  const writes = (msg.meta?.notionWrites || []).filter(w => !w.undone && w.undoable);
  if (!writes.length) return { ok: false, error: '这条没有能撤回的 Notion 写入' };
  const dir = notionUndoDir(group.id);
  const load = w => { try { return JSON.parse(fs.readFileSync(path.join(dir, w.id + '.json'), 'utf8')); } catch { return null; } };

  if (!force) {
    const changed = [];
    for (const w of latestWritesPerPage(writes)) {
      const rec = load(w);
      if (!rec || rec.after == null) { changed.push(w.title); continue; }
      const cur = await notionGetMarkdown(w.pageId);
      if (!cur.complete || String(cur.markdown || '') !== String(rec.after)) changed.push(w.title);
    }
    if (changed.length) return { ok: false, needForce: true, changed: [...new Set(changed)] };
  }

  const done = [], failed = [], blockedPages = new Set();
  for (const w of [...writes].reverse()) {
    if (blockedPages.has(w.pageId)) { failed.push(`《${w.title}》：同页较晚操作撤回失败，保留较早备份`); continue; }
    try {
      w.undoPending = true;
      w.undoNote = '撤回请求处理中；若中断，请先核对远端页面';
      saveState(state);
      if (w.kind === 'notion_create_page') {
        const result = await notionRequest('PATCH', `/pages/${w.pageId}`, { in_trash: true }, NOTION_WRITE_VERSION);
        if (result.in_trash !== true && result.archived !== true) throw new Error('Notion 未确认页面已移入回收站');
      } else {
        const rec = load(w);
        if (!rec || rec.before == null) throw new Error('找不到写入前的备份');
        await notionPatchMarkdown(w.pageId, 'replace_content', { new_str: rec.before, allow_deleting_content: false });
        const restored = await notionGetMarkdown(w.pageId);
        if (!restored.complete || restored.markdown !== rec.before) throw new Error('Notion 未完整恢复原文，未标记已撤回，请核对页面');
      }
      w.undoPending = false;
      w.undone = true;
      w.undoneAt = new Date().toISOString();
      const saved = load(w) || {};
      atomicWrite(path.join(dir, w.id + '.json'), JSON.stringify({ ...saved, receipt: w, undoStatus: 'completed' }));
      saveState(state);
      done.push(w.title);
    } catch (e) {
      if (storageFailure) throw storageFailure;
      w.undoNote = `撤回未确认：${e.message}；请先核对远端页面`;
      saveState(state);
      blockedPages.add(w.pageId);
      failed.push(`《${w.title}》：${e.message}`);
    }
  }
  return { ok: failed.length === 0, done, failed };
}

// Execute OpenAI / ChatGPT API or Custom API with exact usage & reasoning token breakdown
async function invokeCustomApi({ group, agent, agentState, model, effort, promptText }) {
  const signal = runContext.getStore();
  signal?.throwIfAborted();
  if (!agent.apiKey || !agent.baseUrl) {
    throw new Error(`@${agent.handle} 尚未填写 API Key，请点击右上角「🔑 API / 提示词」填入 Key 后再试。`);
  }
  if (!Array.isArray(agentState.apiHistory)) {
    agentState.apiHistory = [];
  }
  if (recoverApiTurn(agentState, group, agent.id)) saveState(state);

  const notionOn = Boolean(getNotionToken());
  const canWriteNotion = notionOn && NOTION_WRITE_AGENT_IDS.includes(agent.baseAgentId || agent.id);
  const notionWrites = [];
  const toolCtx = { group, agent, writes: notionWrites, canWrite: canWriteNotion };
  const toolDefs = canWriteNotion ? [...NOTION_TOOLS, ...NOTION_WRITE_TOOLS] : NOTION_TOOLS;
  let sysMsg = agent.systemPrompt || `你是群聊中的 @${agent.handle}。`;
  if (notionOn) {
    sysMsg += `\n你可以用 notion_search（搜索）和 notion_fetch（读页面）读取用户的 Notion。用户提到 Notion 里的资料、设定、页面时，先查再答，并说明读了哪些页面；不要编造没读到的内容。`;
  }
  if (canWriteNotion) {
    sysMsg += `\n你还能写 Notion：notion_create_page（新建子页面）、notion_append（末尾追加）、notion_edit（按原文替换，新文留空即删除）、notion_replace_page（整页重写）。只在用户明确要你写进、改、删 Notion 时才用；写之前先 notion_fetch 读一遍目标页面，它返回的就是 Notion 原文；写入结果会带改后全文，直接用它核对和继续改，不用再读一遍。结果里有失败项就补上，全部做完再回答。改几处用 notion_edit，只有用户要求整页重写才用 notion_replace_page。内容用 Markdown。每次写入要等用户在网页上点允许，工具返回「没有执行」时如实告诉用户，不要说已写入。写完在回答里说明写了哪个页面、改了什么。`;
  }

  const privateToolCalls = [];

  // 方案 2：消息里贴了 Notion 链接，先自动读出来附在提问后面
  let userContent = promptText;
  const prefetchedIds = [];
  if (notionOn) {
    if (!Array.isArray(agentState.notionPrefetched)) agentState.notionPrefetched = [];
    const ids = extractNotionIdsFromText(promptText).filter(id => !agentState.notionPrefetched.includes(id));
    const blocks = [];
    for (const id of ids) {
      try {
        const r = await (canWriteNotion ? notionFetchForEdit : notionFetch)(id);
        blocks.push(`=== Notion 页面《${r.title}》（id: ${id}）===\n${r.text}`);
        prefetchedIds.push(id);
        privateToolCalls.push({ type: 'Notion 自动读链接', summary: `读取《${r.title}》`, tokens: estimateTokens(r.text) });
      } catch (e) {
        signal?.throwIfAborted();
        blocks.push(`=== Notion 链接 ${id} 读取失败：${e.message} ===`);
        privateToolCalls.push({ type: 'Notion 自动读链接', summary: `读取失败：${e.message}`, tokens: 0 });
      }
    }
    if (blocks.length) {
      userContent += `\n\n[系统已自动读取消息里的 Notion 链接，内容如下]\n${blocks.join('\n\n')}`;
    }
  }

  const baseUrl = agent.baseUrl.replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
  const chosenModel = model || agent.defaultModel || modelIds(agent.models)[0];

  // 本轮先用草稿；失败时保留已执行工具及完整配对的结果，防止下轮重复副作用。
  const turnMsgs = [{ role: 'user', content: userContent }];
  let useTools = notionOn;
  // 改 Notion 要读好几页再分批写；只读的讨论也常要翻十几页设定（2026-11-20 Qwen 6 轮不够），统一 15 轮
  const MAX_TOOL_ROUNDS = 15;
  const toolLimitNote = `\n\n【系统提示】这一轮工具调用次数已用完（上限 ${MAX_TOOL_ROUNDS} 轮），不能再调用工具。请如实列出已做完和没做完的事，说明是次数用完才停下，用户回复「继续」就能接着做。`;
  let promptTokens = 0, cachedTokens = 0, reasoningTokens = 0, rawCompletion = 0;
  let receiptCount = 0, missingReceipts = false;
  let contextTokens = null;
  let reply = '', rawReply = '';
  let activeToolCallId = null;
  const apiTurnId = 'at_' + crypto.randomUUID();
  const checkpoint = () => {
    agentState.sessionId ||= 'api_' + crypto.randomUUID();
    agentState.pendingApiTurn = { id: apiTurnId, agentId: agent.id, sessionId: agentState.sessionId, messages: structuredClone(turnMsgs), prefetchedIds: [...prefetchedIds], activeToolCallId };
    saveState(state);
  };

  const mappedEffort = effectiveEffort(agent, chosenModel, effort);
  const isReasoningModel = /^(o1|o3|o4|gpt-5|gpt-6|deepseek-reasoner)/i.test(chosenModel);
  // OpenAI 官方：推理模型在 chat/completions 里不能同时用工具，改走 /v1/responses
  const isOpenAiOfficial = /^https:\/\/api\.openai\.com\//i.test(baseUrl);

  // chat 格式的历史 → responses 的 input 条目
  const toResponsesInput = (msgs) => {
    const items = [];
    for (const m of msgs) {
      if (m.role === 'tool') {
        items.push({ type: 'function_call_output', call_id: m.tool_call_id, output: String(m.content || '') });
      } else if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        if (m.content) items.push({ role: 'assistant', content: m.content });
        for (const c of m.tool_calls) {
          items.push({ type: 'function_call', call_id: c.id, name: c.function?.name, arguments: c.function?.arguments || '{}' });
        }
      } else {
        items.push({ role: m.role, content: String(m.content || '') });
      }
    }
    return items;
  };

  // 对方服务器临时出错（5xx / 429）时等 2 秒重试一次
  const postJson = async (url, body) => {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await requestText(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${agent.apiKey}` },
          body: JSON.stringify(body),
          signal
        });
      } catch (e) {
        signal?.throwIfAborted();
        throw e;
      }
      if ((res.status >= 500 || res.status === 429) && attempt === 0) {
        markActivity('retry');
        await delay(2000, undefined, { signal });
        continue;
      }
      return res;
    }
  };

  const callModel = async (round, withTools, extraNote = '') => {
    const history = [...agentState.apiHistory, ...turnMsgs];
    const lastRound = round === MAX_TOOL_ROUNDS;
    const systemText = (withTools && lastRound ? sysMsg + toolLimitNote : sysMsg) + extraNote;
    if (withTools && isOpenAiOfficial && isReasoningModel) {
      const body = {
        model: chosenModel,
        instructions: systemText,
        input: toResponsesInput(history),
        store: false,
        tools: toolDefs.map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters })),
        tool_choice: lastRound ? 'none' : 'auto'
      };
      if (mappedEffort) body.reasoning = { effort: mappedEffort };
      const res = await postJson(`${baseUrl.replace(/\/chat\/completions$/, '')}/responses`, body);
      if (!res.ok) return { error: { status: res.status, text: res.text } };
      const data = JSON.parse(res.text);
      const out = data.output || [];
      const content = out.filter(o => o.type === 'message')
        .flatMap(o => o.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('');
      const calls = out.filter(o => o.type === 'function_call')
        .map(o => ({ id: o.call_id, type: 'function', function: { name: o.name, arguments: o.arguments } }));
      const u = data.usage || {};
      return {
        content, calls,
        usage: normalizeApiUsage(data.usage)
      };
    }

    const body = {
      model: chosenModel,
      messages: [{ role: 'system', content: systemText }, ...history]
    };
    if (withTools) {
      body.tools = toolDefs;
      if (lastRound) body.tool_choice = 'none';
    }
    if (isReasoningModel && mappedEffort) body.reasoning_effort = mappedEffort;
    const res = await postJson(endpoint, body);
    if (!res.ok) return { error: { status: res.status, text: res.text } };
    const data = JSON.parse(res.text);
    if (!Array.isArray(data.choices)) return { error: { status: res.status, text: `接口没返回内容：${JSON.stringify(data).slice(0, 200)}` } };
    const msg = data.choices[0]?.message || {};
    const u = data.usage || {};
    return {
      content: msg.content || '',
      calls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
      reasoningContent: msg.reasoning_content,
      usage: normalizeApiUsage(data.usage)
    };
  };

  try {
  let textCallNote = '';
  // 模型把工具调用写进正文的几种常见格式
  const looksLikeTextToolCall = text => /<invoke\s+name=|<\/?tool_call>|<function_calls>|<\|tool_call/i.test(String(text || ''));
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    signal?.throwIfAborted();
    contextTokens = null; // A failed later request must not reuse an older context snapshot.
    const r = await callModel(round, useTools, textCallNote);
    if (r.error) {
      // 有的模型不支持工具调用：去掉工具重试一次（链接预读的内容还在）
      if (useTools && r.error.status === 400 && /tool|function/i.test(r.error.text) && !turnMsgs.some(m => m.role === 'tool')) {
        useTools = false;
        privateToolCalls.push({ type: 'Notion 工具', summary: '这个模型不支持工具调用，只能读消息里贴的链接', tokens: 0 });
        round--;
        continue;
      }
      throw new Error(`API 请求失败 (HTTP ${r.error.status}): ${r.error.text.slice(0, 300)}`);
    }
    if (r.usage.measurement === 'exact') receiptCount++; else missingReceipts = true;
    promptTokens += r.usage.inputTokens || 0;
    cachedTokens += r.usage.cachedTokens || 0;
    reasoningTokens += r.usage.billablePrivateTokens || 0;
    rawCompletion += r.usage.billableOutputTokens || 0;
    contextTokens = r.usage.contextTokens;
    signal?.throwIfAborted();

    if (useTools && r.calls.length && round < MAX_TOOL_ROUNDS) {
      const asst = { role: 'assistant', content: r.content || '', tool_calls: r.calls };
      if (r.reasoningContent) asst.reasoning_content = r.reasoningContent;
      turnMsgs.push(asst);
      for (const c of r.calls) {
        signal?.throwIfAborted();
        activeToolCallId = c.id;
        toolCtx.apiTurnId = apiTurnId;
        toolCtx.toolCallId = c.id;
        checkpoint();
        const t = await runNotionTool(c.function?.name, c.function?.arguments, toolCtx);
        const text = t.text.length > NOTION_PAGE_CHAR_LIMIT ? t.text.slice(0, NOTION_PAGE_CHAR_LIMIT) + '\n（已截断）' : t.text;
        turnMsgs.push({ role: 'tool', tool_call_id: c.id, content: text });
        activeToolCallId = null;
        checkpoint();
        privateToolCalls.push({ type: 'Notion 工具', summary: t.summary, tokens: estimateTokens(text) });
      }
      continue;
    }
    // 有的模型（如 Qwen）工具次数用完后把想调的工具写成文字 <invoke name=…>：提醒一次重答，还这样就不把这堆标签当回答
    if (useTools && !r.calls.length && looksLikeTextToolCall(r.content)) {
      if (!textCallNote) {
        textCallNote = round === MAX_TOOL_ROUNDS
          ? '\n\n【系统提示】你上一次把工具调用写成了文字。工具次数已用完，不能再调用，也不要再写 <invoke> 之类的标签，直接根据已经读到的内容回答。'
          : '\n\n【系统提示】你上一次把工具调用写成了文字。要调用工具请用正式的工具调用，不要在正文里写 <invoke> 之类的标签。';
        privateToolCalls.push({ type: 'Notion 工具', summary: '模型把工具调用写成了文字，已提醒它重答', tokens: 0 });
        round--;
        continue;
      }
      r.content = `（${agent.handle} 把工具调用写成了文字，没给出正式回答，回复「继续」能让它接着查。）`;
    }
    rawReply = r.content || '';
    // MiniMax 等把思考过程用 <think>…</think> 夹在正文前：群里只显示正文，个人历史保留原样
    reply = rawReply.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '').trim() || '(无返回内容)';
    break;
  }
  signal?.throwIfAborted();
  } catch (e) {
    // A later HTTP failure or cancellation must not erase completed side effects.
    // Finish every declared tool call with a truthful result so the next request
    // has valid chat/responses history, including unexecuted calls in a batch.
    if (turnMsgs.some(m => Array.isArray(m.tool_calls))) {
      const answered = new Set(turnMsgs.filter(m => m.role === 'tool').map(m => m.tool_call_id));
      for (const m of [...turnMsgs]) {
        for (const c of m.tool_calls || []) {
          if (answered.has(c.id)) continue;
          const content = c.id === activeToolCallId
            ? `工具调用中断，结果未能确认：${e.message}。可能已产生远端变更，请先读取核对，不要直接重复写入。`
            : '本轮已中断，此工具尚未执行。不要声称已完成。';
          turnMsgs.push({ role: 'tool', tool_call_id: c.id, content });
          answered.add(c.id);
        }
      }
      turnMsgs.push({ role: 'assistant', content: '本轮回答未完成。以上工具结果已保留；已完成的操作不要重复执行，结果不确定的操作须先读取核对。' });
      agentState.apiHistory.push(...turnMsgs);
      agentState.sessionId ||= 'api_' + Date.now().toString(36);
      if (prefetchedIds.length) agentState.notionPrefetched.push(...prefetchedIds);
      delete agentState.pendingApiTurn;
      saveState(state);
    }
    // 中途出错时已经写进 Notion 的内容也要留痕，出错楼层上照样能撤回
    throw Object.assign(new Error(e.message), { name: e.name, notionWrites, sessionId: agentState.sessionId, usage: {
      inputTokens: receiptCount ? promptTokens : null, cachedTokens: receiptCount ? cachedTokens : null,
      outputTokens: receiptCount ? Math.max(0, rawCompletion - reasoningTokens) : null,
      billableOutputTokens: receiptCount ? rawCompletion : null, billablePrivateTokens: receiptCount ? reasoningTokens : null,
      privateToolTokens: privateToolCalls.reduce((n, c) => n + (c.tokens || 0), 0), privateToolCalls,
      contextTokens, contextDeltaTokens: null, measurement: receiptCount ? 'partial' : 'unknown', cacheKnown: receiptCount > 0
    } });
  }

  turnMsgs.push({ role: 'assistant', content: publicMessageText(group, { content: rawReply || reply }) });
  agentState.apiHistory.push(...turnMsgs);
  if (prefetchedIds.length) agentState.notionPrefetched.push(...prefetchedIds);
  if (agentState.pendingApiTurn) { delete agentState.pendingApiTurn; saveState(state); }

  const cleanOutTokens = receiptCount ? Math.max(0, rawCompletion - reasoningTokens) : null;

  if (reasoningTokens > 0) {
    privateToolCalls.push({
      type: 'API 内部推理链',
      summary: '模型内部思维链（不写入群聊上下文）',
      tokens: reasoningTokens
    });
  }
  const toolTokens = privateToolCalls.reduce((n, c) => n + (c.tokens || 0), 0);
  const previous = previousUsage(group, agent.id, agentState.sessionId);

  return {
    reply,
    sessionId: agentState.sessionId || ('api_' + Date.now().toString(36)),
    usage: {
      measurement: !receiptCount ? 'unknown' : missingReceipts ? 'partial' : 'exact',
      cacheKnown: receiptCount > 0,
      inputTokens: receiptCount ? promptTokens : null,
      cachedTokens: receiptCount ? cachedTokens : null,
      outputTokens: cleanOutTokens,
      privateToolTokens: toolTokens,
      billablePrivateTokens: reasoningTokens,
      billableOutputTokens: receiptCount ? rawCompletion : null,
      contextTokens,
      contextDeltaTokens: contextTokens == null || (agentState.sessionId && previous.contextTokens == null)
        ? null : contextTokens - (previous.contextTokens || 0),
      privateToolCalls
    },
    notionWrites
  };
}

// ---------- 接力与自由讨论（后台跑，前端轮询 /api/groups/live 看进度） ----------
const liveRuns = new Map(); // groupId -> 进行中的接力 / 讨论状态（只在内存里，重启就没了）

function stopRun(grp, immediate = false) {
  const lv = liveRuns.get(grp.id);
  if (!lv) return;
  lv.stopping = true;
  if (immediate) lv.controller.abort(new Error('已叫停'));
}

function latestSeqOf(grp) {
  return grp.messages.length ? grp.messages[grp.messages.length - 1].seq : 0;
}

// 楼层号：空 → null（没填），正整数 → 数字，其他 → false（填错）
function parseStartSeq(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(String(value).trim().replace(/^#/, ''));
  return Number.isInteger(n) && n >= 1 ? n : false;
}

function defaultFreeTalkConfig() {
  const ids = [];
  for (const h of ['ChatGPT', 'Claude', 'Gemini', 'DeepSeek']) {
    const a = state.agents.find(x => x.handle === h);
    if (a) ids.push(a.id);
  }
  return { enabled: false, participants: ids, maxPerAgent: {}, costCap: 1 };
}

function freeTalkConfig(grp) {
  if (!grp.freeTalk) grp.freeTalk = defaultFreeTalkConfig();
  if (!grp.freeTalk.maxPerAgent) grp.freeTalk.maxPerAgent = {};
  if (typeof grp.freeTalk.costCap !== 'number') grp.freeTalk.costCap = 1;
  return grp.freeTalk;
}

function publicLive(grp) {
  const lv = liveRuns.get(grp.id);
  const approvals = publicApprovals(grp.id);
  const publicProgress = Object.values(grp.pendingPublicProgress || {}).map(p => ({ ...p, interrupted: !lv?.running || lv.activity?.[p.agentId]?.startedAt !== p.startedAt }));
  const documentBusy = withDocumentLease.isBusy(grp.id);
  if (!lv) return { running: documentBusy, documentBusy, approvals, publicProgress, storageError: storageFailure?.message || null };
  return {
    approvals,
    publicProgress,
    storageError: storageFailure?.message || null,
    running: Boolean(lv.running || documentBusy),
    documentBusy,
    mode: lv.mode,
    round: lv.round || 0,
    thinking: [...lv.thinking],
    skippedRound: [...(lv.skippedRound || [])],
    spoken: lv.spoken || {},
    queue: (lv.queue || []).map(a => a.id),
    relayDone: lv.relayDone || 0,
    relayTotal: lv.relayTotal || 0,
    apiCostUsd: lv.apiCostUnknown ? null : Number((lv.apiCostUsd || 0).toFixed(4)),
    knownApiCostUsd: Number((lv.apiCostUsd || 0).toFixed(4)),
    apiCostUnknown: Boolean(lv.apiCostUnknown),
    costCap: lv.costCap ?? null,
    stopping: Boolean(lv.stopping),
    cancelling: lv.controller.signal.aborted,
    activity: Object.fromEntries(Object.entries(lv.activity || {}).map(([id, activity]) => [id, activityStatus(activity)])),
    startedAt: lv.startedAt
  };
}

// ---------- 跑完提醒：网页开着时经 /api/events 推给网页弹浏览器通知，网页全关了就由服务器发 Mac 通知 ----------
const eventClients = new Set();

function notifySettings() {
  if (!state.notify || typeof state.notify !== 'object') state.notify = { enabled: true, sound: true };
  if (typeof state.notify.enabled !== 'boolean') state.notify.enabled = true;
  if (typeof state.notify.sound !== 'boolean') state.notify.sound = true;
  return state.notify;
}

function plainSnippet(text = '', max = 60) {
  const t = String(text)
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function broadcastEvent(evt) {
  const line = `data: ${JSON.stringify(evt)}\n\n`;
  for (const c of eventClients) { try { c.write(line); } catch (e) { eventClients.delete(c); } }
}

function macNotify(title, body, sound) {
  // 系统通知只有 Mac 有；别的系统靠网页里的提示。
  if (TEST_MODE || !IS_MAC) return;
  const q = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const script = `display notification ${q(body)} with title ${q(title)}` + (sound ? ' sound name "Glass"' : '');
  execFile('osascript', ['-e', script], () => {});
}

let runCounter = 0;
function announceRunFinished(grp, lv, extra = {}) {
  const from = lv.startSeq || 0;
  const fresh = grp.messages.filter(m => m.seq > from);
  const replies = fresh.filter(m => m.role === 'assistant');
  const errors = fresh.filter(m => m.role === 'error');
  const last = replies[replies.length - 1];
  const handles = [...new Set(replies.map(m => m.senderHandle))];
  const groupName = grp.name || '群聊';

  let title, body;
  if (errors.length) {
    title = `${groupName} · 出错了`;
    body = errors.map(m => plainSnippet(m.content.replace(/^❌\s*/, ''), 50)).join('；');
    if (replies.length) body = `${replies.length} 条回复，另有 ` + body;
  } else if (lv.mode === 'free') {
    title = `${groupName} · 自由讨论结束`;
    body = `${extra.endReason || '已结束'}，共 ${lv.round || 0} 轮、${replies.length} 条发言`;
  } else if (replies.length > 1) {
    title = `${groupName} · ${replies.length} 条回复`;
    body = `${handles.map(h => '@' + h).join(' ')}｜最后 @${last.senderHandle}：${plainSnippet(last.content, 40)}`;
  } else if (last) {
    title = `${groupName} · @${last.senderHandle} 回好了`;
    body = plainSnippet(last.content) || '（空回复）';
  } else {
    title = `${groupName} · 已停止`;
    body = '这一轮没有新回复';
  }
  if (lv.stopping && lv.mode !== 'free') title = `${groupName} · 已停止`;

  const evt = {
    type: 'run-finished', runId: `run_${Date.now()}_${++runCounter}`, groupId: grp.id, groupName,
    mode: lv.mode, replyCount: replies.length, errorCount: errors.length, title, body, lastSeq: latestSeqOf(grp)
  };
  const cfg = notifySettings();
  if (!cfg.enabled) return;
  if (eventClients.size) broadcastEvent(evt);
  else macNotify(title, body, cfg.sound);
}

const SKIP_RE = /^\s*[\[【(（]?\s*(跳过|pass|skip)\s*[\]】)）]?[。.!！]?\s*$/i;

// 让一个 AI 读到 upToSeq 为止的新楼层并回复一次；allowSkip 时它可以只回「[跳过]」（不占楼层）
async function runAgentTurn(grp, agent, options) {
  return runAgentTurnWithLease(grp, agent, options);
}

async function runAgentTurnWithLease(grp, agent, options) {
  const lv = liveRuns.get(grp.id);
  const startedAt = Date.now();
  const activity = { startedAt, lastActivityAt: startedAt, stage: 'starting', idleNotified: false };
  if (lv) (lv.activity ||= {})[agent.id] = activity;
  const timer = setInterval(() => {
    if (runContext.getStore()?.aborted || !shouldNotifyIdle(activity)) return;
    const apiWait = activity.stage === 'api';
    const evt = {
      type: 'run-idle', runId: `idle_${grp.id}_${agent.id}_${activity.lastActivityAt}`,
      groupId: grp.id, groupName: grp.name, agentId: agent.id,
      title: `${grp.name} · @${agent.handle} 暂无新活动`,
      body: apiWait ? '已等 5 分钟，接口尚未返回数据，内部进度不可见。仍在等待，可手动叫停。'
        : '已有 5 分钟没收到新活动，仍在等待，可手动叫停。'
    };
    if (eventClients.size) broadcastEvent(evt);
    else if (notifySettings().enabled) macNotify(evt.title, evt.body, notifySettings().sound);
  }, 10000);
  timer.unref();
  try {
    return await notionTokenContext.run(grp.notionConfig?.token || getNotionToken(), () => activityContext.run(activity, () => performAgentTurn(grp, agent, { ...options, startedAt })));
  } finally {
    clearInterval(timer);
    if (lv) delete lv.activity[agent.id];
  }
}

async function performAgentTurn(grp, agent, { upToSeq, instruction, allowSkip, overrides = {}, tag = {}, startedAt = Date.now() }) {
  agent = groupAgents(grp).find(a => a.id === agent.id) || agent;
  if (!grp.agentStates[agent.id]) {
    grp.agentStates[agent.id] = { sessionId: null, lastReadSeq: 0, apiHistory: [] };
  }
  const agentState = grp.agentStates[agent.id];
  const usageCallId = 'call_' + crypto.randomUUID();
  const callCreatedAt = new Date().toISOString();
  // 补读太长时较早的楼层写成文件，放在 AI 能读的群文件夹里，这次回复结束就删
  const spillDir = agent.type?.startsWith('cli-') ? path.join(ensureGroupFilesDir(grp.id), '_backlog', usageCallId) : undefined;
  const inc = buildIncrementalPrompt({ group: grp, agent, agentState, upToSeq, instruction, spillDir });
  const chosenModel = selectModel(agent, overrides.model?.[agent.id] || agentState.lastModel || agent.defaultModel);
  const requestedEffort = overrides.effort?.[agent.id] || agentState.lastEffort || agent.defaultEffort;
  const chosenEffort = effectiveEffort(agent, chosenModel, requestedEffort);
  const progress = { callId: usageCallId, agentId: agent.id, handle: agent.handle, startedAt, entries: [] };
  const publishProgress = (id, text) => {
    if (!text.trim() || storageFailure) return;
    // Literal public prose only; file directives here are never executed.
    const entry = progress.entries.find(e => e.id === id);
    if (entry) entry.text = text;
    else progress.entries.push({ id, text, createdAt: new Date().toISOString() });
    (grp.pendingPublicProgress ||= {})[usageCallId] = progress;
    // Progress is live-only until a normal state commit / turn completion.
    // publicLive carries it even when the persisted group revision is unchanged.
  };
  const finishProgress = finalText => {
    delete (grp.pendingPublicProgress || {})[usageCallId];
    return earlierPublicProgress(progress.entries, finalText);
  };
  const args = { group: grp, agent, agentState, model: chosenModel, effort: chosenEffort, promptText: inc.fullPrompt, skillDirs: [], publishProgress };

  try {
    runContext.getStore()?.throwIfAborted();
    if (TEST_MODE) throw new Error('测试模式禁止真实 AI 调用');
    if (inc.spillFiles?.length) {
      if (!spillDir) throw new Error('补读内容太长，这个通道没法分文件读');
      fs.mkdirSync(spillDir, { recursive: true });
      for (const f of inc.spillFiles) fs.writeFileSync(path.join(spillDir, f.name), f.content, { encoding: 'utf8', mode: 0o600 });
      publishProgress('backlog-files', `群聊补读太长，较早的 #${inc.spillFiles[0].fromSeq}～#${inc.spillFiles.at(-1).toSeq} 分成 ${inc.spillFiles.length} 个文件让它自己读`);
    }
    let result;
    if (agent.type === 'cli-codex') result = await invokeCodexCli(args);
    else if (agent.type === 'cli-claude') result = await invokeClaudeCli(args);
    else if (agent.type === 'cli-gemini') result = await invokeGeminiCli(args);
    else result = await invokeCustomApi(args);

    agentState.attachmentReadSeqs = [...new Set([...(agentState.sessionId ? agentState.attachmentReadSeqs || [] : []), ...inc.includedAttachmentSeqs])];
    agentState.sessionId = result.sessionId;
    delete agentState.incompleteTurn;
    agentState.lastReadSeq = Math.max(agentState.lastReadSeq || 0, upToSeq);
    agentState.lastModel = chosenModel;
    agentState.lastEffort = chosenEffort;
    agentState.promptConfig = inc.promptConfig;

    const usage = result.usage || { measurement: 'unknown', inputTokens: null, cachedTokens: null, outputTokens: null, contextTokens: null, privateToolCalls: [] };
    const call = { id: usageCallId, agentId: agent.id, sessionId: result.sessionId, model: chosenModel, createdAt: callCreatedAt, usage };
    const costUsd = calculateCostUsd(chosenModel, usage);
    const apiCost = agent.isSubscription ? 0 : costUsd || 0;

    progress.entries = earlierPublicProgress(progress.entries, result.reply);
    if (allowSkip && SKIP_RE.test(String(result.reply || '')) && !result.notionWrites?.length && !progress.entries.length) {
      finishProgress(result.reply);
      recordUsageCall(grp, { ...call, status: 'skipped', costUsd });
      saveState(state);
      return { skipped: true, costUsd, apiCost, apiCostUnknown: !agent.isSubscription && (costUsd == null || usage.measurement === 'partial') };
    }
    if (allowSkip && SKIP_RE.test(String(result.reply || ''))) result.reply = '本轮工具操作已完成，明细见下方。';
    const reply = String(result.reply);
    const replySeq = grp.nextSeq++;
    const replyId = 'msg_' + crypto.randomUUID();
    recordUsageCall(grp, { ...call, status: 'success', costUsd, messageId: replyId });
    grp.messages.push({
      id: replyId,
      seq: replySeq,
      role: 'assistant',
      agentId: agent.id,
      senderHandle: agent.handle,
      senderName: agent.name,
      avatar: agent.avatar,
      color: agent.color,
      isSubscription: Boolean(agent.isSubscription),
      content: reply,
      createdAt: new Date().toISOString(),
      ignored: false,
      meta: {
        durationMs: Math.max(0, Date.now() - startedAt),
        usageCallId,
        publicProgress: finishProgress(reply),
        totalCostUsd: summarizeAgentUsage(grp, agent.id, result.sessionId).totalCostUsd,
        model: chosenModel,
        effort: chosenEffort,
        requestedEffort: requestedEffort || null,
        cleanPrompt: agent.cleanPrompt !== false,
        sessionId: result.sessionId,
        reusedSession: inc.reusedSession,
        previousCursor: inc.previousCursor,
        unreadCount: inc.unreadCount,
        unreadFrom: inc.unreadFrom,
        unreadTo: inc.unreadTo,
        unreadTokensEst: inc.unreadTokensEst,
        newCursor: agentState.lastReadSeq,
        relayIndex: tag.relayIndex || null,
        freeRound: tag.freeRound || null,
        notionWrites: result.notionWrites?.length ? result.notionWrites : undefined,
        usage,
        costUsd
      }
    });
    attachNotionReceipts(grp, result.notionWrites);
    saveState(state);
    return { skipped: false, costUsd, apiCost, apiCostUnknown: !agent.isSubscription && (costUsd == null || usage.measurement === 'partial') };
  } catch (err) {
    if (storageFailure) throw storageFailure;
    const cancelled = runContext.getStore()?.aborted;
    if (agent.type?.startsWith('cli-')) {
      const sessionId = err.sessionId || recoverCliSession(err.stdout, agent.type, agentState.sessionId);
      if (sessionId) {
        agentState.sessionId = sessionId;
        err.sessionId = sessionId;
        agentState.lastModel = chosenModel;
        agentState.lastEffort = chosenEffort;
        agentState.promptConfig = inc.promptConfig;
      }
      agentState.incompleteTurn = { status: cancelled ? 'cancelled' : 'failed', upToSeq, at: new Date().toISOString() };
      // Do not advance lastReadSeq: the incomplete request still needs attention.
    }
    const errorId = 'msg_err_' + crypto.randomUUID();
    const usage = err.usage || recoverCliUsage(err.stdout, agent.type, previousUsage(grp, agent.id, agentState.sessionId));
    const costUsd = calculateCostUsd(chosenModel, usage);
    if (agent.type === 'cli-claude' && typeof usage.sessionCostUsd === 'number') agentState.claudeTotalCostUsd = usage.sessionCostUsd;
    recordUsageCall(grp, { id: usageCallId, agentId: agent.id, sessionId: err.sessionId || agentState.sessionId, model: chosenModel, createdAt: callCreatedAt, status: cancelled ? 'cancelled' : 'failed', usage, costUsd, messageId: errorId });
    grp.messages.push({
      id: errorId,
      seq: grp.nextSeq++,
      role: cancelled ? 'system' : 'error',
      agentId: agent.id,
      senderHandle: agent.handle,
      senderName: agent.name,
      content: cancelled ? `已叫停 @${agent.handle} 的本次回复。` : `❌ @${agent.handle} 调用出错：${err.message}`,
      createdAt: new Date().toISOString(),
      ignored: true,
      meta: {
        durationMs: Math.max(0, Date.now() - startedAt),
        publicProgress: finishProgress(''),
        usageCallId, usage, costUsd, model: chosenModel, sessionId: err.sessionId || agentState.sessionId,
        ...(err.notionWrites?.length ? { notionWrites: err.notionWrites } : {})
      }
    });
    attachNotionReceipts(grp, err.notionWrites);
    saveState(state);
    return { skipped: true, cancelled: Boolean(cancelled), error: cancelled ? undefined : err.message, costUsd, apiCost: agent.isSubscription ? 0 : costUsd || 0, apiCostUnknown: !agent.isSubscription && (costUsd == null || usage.measurement === 'partial') };
  } finally {
    if (spillDir) fs.rmSync(spillDir, { recursive: true, force: true });
  }
}

function pushSystemNote(grp, text) {
  grp.messages.push({
    id: 'msg_sys_' + Date.now(),
    seq: grp.nextSeq++,
    role: 'system',
    senderName: '系统',
    content: text,
    createdAt: new Date().toISOString(),
    ignored: true
  });
  saveState(state);
}

// 普通模式：按 @ 的顺序一个接一个（允许重复 @，比如 1-2-3-1-2-3）
async function runRelay(grp) {
  const lv = liveRuns.get(grp.id);
  try {
    while (lv.queue.length && !lv.stopping) {
      const agent = lv.queue.shift();
      lv.thinking = new Set([agent.id]);
      const idx = lv.relayDone + 1;
      await runAgentTurn(grp, agent, {
        upToSeq: latestSeqOf(grp),
        overrides: lv.overrides,
        tag: { relayIndex: lv.relayTotal > 1 ? `${idx}/${lv.relayTotal}` : null }
      });
      lv.relayDone++;
      lv.thinking = new Set();
    }
    if (lv.stopping && lv.queue.length) {
      pushSystemNote(grp, `接力已停止，剩下 ${lv.queue.length} 棒没跑。`);
    }
  } finally {
    lv.running = false;
    lv.thinking = new Set();
    liveRuns.delete(grp.id);
    try { if (!storageFailure) announceRunFinished(grp, lv); } catch (e) { console.error('notify error:', e); }
  }
}

// 自由讨论：每轮所有参与者同时想，各自决定说还是跳过；全员跳过 / 说满 / 花费到上限 / 你关掉开关，都在这一轮说完后停
async function runFreeTalk(grp) {
  const lv = liveRuns.get(grp.id);
  const cfg = freeTalkConfig(grp);
  let endReason = '';
  try {
    while (true) {
      // 你在消息里 @ 了谁，先让他们按顺序说
      while (lv.priority.length && !lv.controller.signal.aborted) {
        const agent = lv.priority.shift();
        lv.thinking = new Set([agent.id]);
        const r = await runAgentTurn(grp, agent, { upToSeq: latestSeqOf(grp), overrides: lv.overrides, tag: { freeRound: lv.round || 1 } });
        lv.thinking = new Set();
        if (!r.skipped) lv.spoken[agent.id] = (lv.spoken[agent.id] || 0) + 1;
        lv.apiCostUsd += r.apiCost || 0;
        if (r.apiCostUnknown) lv.apiCostUnknown = true;
      }
      if (lv.stopping) { endReason = '已按你的要求停下'; break; }
      if (lv.apiCostUnknown) { endReason = '部分 API 费用未知，当前轮已完成；无法核对预算，已停止'; break; }
      if (lv.apiCostUsd >= lv.costCap) { endReason = `API 花费到了上限 $${lv.costCap}`; break; }

      const max = id => Number(cfg.maxPerAgent?.[id]) || 5;
      const eligible = (cfg.participants || [])
        .map(id => groupAgents(grp).find(a => a.id === id))
        .filter(a => a && (lv.spoken[a.id] || 0) < max(a.id));
      if (!eligible.length) { endReason = '每个人都说满了次数'; break; }

      lv.round++;
      lv.userInterjected = false;
      lv.thinking = new Set(eligible.map(a => a.id));
      lv.skippedRound = new Set();
      const upTo = latestSeqOf(grp);
      const names = (cfg.participants || []).map(id => groupAgents(grp).find(a => a.id === id)?.handle).filter(Boolean);
      let spokeThisRound = 0;
      let roundFailed = false, roundError;
      // A failed member may leave another member awaiting an already-sent
      // Notion write. Cancel what is cancellable, but keep the run visible until
      // every member has settled; never advertise idle while external work lives.
      await Promise.allSettled(eligible.map(async agent => {
        try {
          const left = max(agent.id) - (lv.spoken[agent.id] || 0);
          const instruction = `[自由讨论 第 ${lv.round} 轮｜参与者：${names.map(n => '@' + n).join(' ')}｜你还能发言 ${left} 次]\n` +
            `这是群里的自由讨论，大家同时在想。你可以接别人的话、反驳、补充或提出新角度，像群聊一样简短直接，不要复述别人说过的话。` +
            `如果你现在没有新的、有价值的内容，只回复「[跳过]」这两个字，不要写别的。`;
          const r = await runAgentTurn(grp, agent, { upToSeq: upTo, instruction, allowSkip: true, overrides: lv.overrides, tag: { freeRound: lv.round } });
          lv.apiCostUsd += r.apiCost || 0;
          if (r.apiCostUnknown) lv.apiCostUnknown = true;
          if (r.skipped) lv.skippedRound.add(agent.id);
          else { lv.spoken[agent.id] = (lv.spoken[agent.id] || 0) + 1; spokeThisRound++; }
        } catch (error) {
          if (!roundFailed) {
            roundFailed = true;
            roundError = error;
            lv.stopping = true;
            if (!lv.controller.signal.aborted) lv.controller.abort(error);
          }
          throw error;
        } finally {
          lv.thinking.delete(agent.id);
        }
      }));
      if (roundFailed) throw roundError;
      lv.thinking = new Set();
      if (lv.controller.signal.aborted) { endReason = '已立即叫停'; break; }
      // 停下 / 花费上限放到下一圈开头判断：这样你插话时 @ 的人还是会先回完再停
      if (!spokeThisRound && !lv.userInterjected && !lv.priority.length) { endReason = '这一轮大家都没有新补充'; break; }
    }
    pushSystemNote(grp, `自由讨论结束：${endReason}（共 ${lv.round} 轮）。`);
  } finally {
    lv.running = false;
    lv.thinking = new Set();
    liveRuns.delete(grp.id);
    try { if (!storageFailure) announceRunFinished(grp, lv, { endReason: endReason || '出错中断' }); } catch (e) { console.error('notify error:', e); }
  }
}

// 按出现顺序精确匹配当前群成员，允许重复，不把实例名回退匹配为基础成员。
function parseMentionSequence(text, grp) {
  return mentionTokens(text, groupAgents(grp)).map(token => token.agent);
}

// Compute overall group context vs per-AI private context summary
function computeContextSummary(group, agents) {
  const activeMessages = (group.messages || []).filter(m => !m.ignored && m.role !== 'system' && m.role !== 'error');
  const publicChatTokens = activeMessages.reduce((sum, m) => sum + estimateTokens(publicMessageText(group, m)), 0);
  const maxSeq = group.messages?.length ? group.messages[group.messages.length - 1].seq : 0;

  let totalGroupCostUsd = 0;
  let totalGroupTokens = 0;

  const perAgent = agents.map(a => {
    const st = group.agentStates?.[a.id] || { sessionId: null, lastReadSeq: 0 };
    const unreadFloors = unreadPublicMessages(group, a.id, st.lastReadSeq || 0);
    const pendingUnreadTokens = unreadFloors.reduce((sum, m) => sum + estimateTokens(publicMessageText(group, m)), 0);
    const summary = summarizeAgentUsage(group, a.id, st.sessionId);
    const { publicReplyTokens, privateToolTokens, totalInputTokens, totalCachedTokens, toolCallCount } = summary;
    totalGroupCostUsd += summary.knownCostUsd;
    totalGroupTokens += totalInputTokens + summary.billableOutputTokens;

    return {
      agentId: a.id,
      handle: a.handle,
      name: a.name,
      color: a.color,
      isSubscription: Boolean(a.isSubscription),
      sessionId: st.sessionId || null,
      lastReadSeq: st.lastReadSeq || 0,
      maxSeq,
      unreadCount: unreadFloors.length,
      pendingUnreadTokens,
      publicReplyTokens,
      privateToolTokens, // Private tool calls + internal reasoning (ONLY in personal session!)
      totalInputTokens,
      totalCachedTokens,
      toolCallCount,
      ...summary
    };
  });

  // Removed members keep contributing to group totals, without remaining routable.
  const activeIds = new Set(agents.map(a => a.id));
  const historicIds = new Set([...Object.keys(group.agentStates || {}), ...(group.usageLedger || []).map(row => row.agentId), ...group.messages.map(m => m.agentId)].filter(Boolean));
  const historic = [...historicIds].filter(id => !activeIds.has(id)).map(id => summarizeAgentUsage(group, id, group.agentStates?.[id]?.sessionId));
  for (const summary of historic) {
    totalGroupCostUsd += summary.knownCostUsd;
    totalGroupTokens += summary.totalInputTokens + summary.billableOutputTokens;
  }

  return {
    publicChatTokens,
    totalPublicTokens: publicChatTokens,
    totalGroupTokens,
    knownGroupCostUsd: Number(totalGroupCostUsd.toFixed(5)),
    totalGroupCostUsd: [...perAgent, ...historic].some(a => a.unknownCostCalls) ? null : Number(totalGroupCostUsd.toFixed(5)),
    maxSeq,
    perAgent
  };
}

function launchTerminalLogin(cliType) {
  const loginArgs = { claude: ['auth', 'login'], codex: ['login'], gemini: [] }[cliType];
  if (!loginArgs) throw new Error('Unknown CLI type');
  if (!IS_MAC) {
    const bin = CLI_PATHS[cliType];
    if (!IS_WIN || !bin) throw new Error(`请在终端里运行：${[cliType, ...loginArgs].join(' ')}`);
    openWindowsTerminal(bin, loginArgs, CHILD_ENV);
    return;
  }
  // 用 Gemini.app 里的 agy 时，登录在 Gemini.app 里做，不开独立版 gemini
  if (cliType === 'gemini' && CLI_PATHS.agy) {
    execFileSync('open', ['-a', 'Gemini']);
    return;
  }
  let cmd = '';
  if (cliType === 'claude') {
    cmd = `PATH="/usr/local/bin:/opt/homebrew/bin:$PATH" '${CLI_PATHS.claude}' auth login`;
  } else if (cliType === 'codex') {
    cmd = `PATH="/usr/local/bin:/opt/homebrew/bin:$PATH" '${CLI_PATHS.codex}' login`;
  } else if (cliType === 'gemini') {
    cmd = `PATH="/usr/local/bin:/opt/homebrew/bin:$PATH" '${CLI_PATHS.gemini}'`;
  } else {
    throw new Error('Unknown CLI type');
  }
  const script = `tell application "Terminal"
    activate
    do script ${JSON.stringify(cmd)}
  end tell`;
  execFileSync('osascript', ['-e', script]);
}

function readJsonBody(req) {
  return readBoundedJson(req);
}

function sendJson(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(publicPayload(data)));
}

async function refreshSavedModels(agentId) {
  const agent = state.agents.find(a => a.id === agentId);
  if (!agent) throw Error('通道不存在');
  const config = { type: agent.type, baseUrl: agent.baseUrl, apiKey: agent.apiKey };
  await refreshCliPaths();
  const result = await refreshAgentModels({ agent: { ...agent }, codexCachePath: CODEX_MODELS_CACHE, codexPath: CLI_PATHS.codex, cli: agent.type === 'cli-codex' ? cliSelections.codex : agent.type === 'cli-claude' ? cliSelections.claude : undefined, agyPath: CLI_PATHS.agy, childEnv: CHILD_ENV });
  const index = state.agents.findIndex(a => a.id === agentId);
  const current = state.agents[index];
  if (!current || Object.keys(config).some(key => current[key] !== config[key])) throw Error('刷新期间通道配置发生变化，本次结果未保存，请重新刷新');
  const models = mergeDiscoveredModels(current, result.models);
  const discovery = { source: result.source, sourceUrl: result.sourceUrl, refreshedAt: result.refreshedAt, sourceUpdatedAt: result.sourceUpdatedAt, cacheUpdatedAt: result.cacheUpdatedAt, cacheClientVersion: result.cacheClientVersion, cli: result.cli, discoveredCount: result.models.length };
  const next = { ...current, models, modelEfforts: { ...current.modelEfforts, ...result.modelEfforts }, modelDiscovery: discovery };
  next.defaultModel = selectModel(next, next.defaultModel);
  followWantedDefault(next);
  saveState({ ...state, agents: state.agents.map(a => a.id === current.id ? next : a) });
  state.agents[index] = next;
  return { ...result, persisted: true, addedCount: models.length - modelIds(current.models).length, modelCatalog: { agentId, models, modelEfforts: next.modelEfforts, discovery } };
}

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function serveStaticFile(res, rootDir, rawRelPath, { cacheControl } = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawRelPath);
  } catch {
    sendJson(res, 400, { error: '静态资源路径编码无效' });
    return true;
  }
  const normalized = decoded.replace(/^\/+/, '');
  const parts = normalized ? normalized.split('/') : ['index.html'];
  if (parts.some(seg => !seg || seg === '.' || seg === '..' || seg.startsWith('.') || seg.includes('\0') || seg.includes('\\'))) {
    return false;
  }
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...parts);
  if (!target.startsWith(root + path.sep)) return false;
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;
  const realRoot = fs.realpathSync(root);
  const realTarget = fs.realpathSync(target);
  if (!realTarget.startsWith(realRoot + path.sep)) return false;
  const ext = path.extname(realTarget).toLowerCase();
  const body = fs.readFileSync(realTarget);
  res.writeHead(200, {
    'Content-Type': STATIC_MIME_TYPES[ext] || 'application/octet-stream',
    ...(cacheControl !== undefined ? { 'Cache-Control': cacheControl } : { 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' }),
  });
  res.end(body);
  return true;
}

// 手机远程访问配置：data/remote-access.json，最多 5 秒重读一次，改了不用重启服务
let remoteCfgCache = { at: 0, cfg: null };
function remoteConfig() {
  if (Date.now() - remoteCfgCache.at > 5000) remoteCfgCache = { at: Date.now(), cfg: loadRemoteConfig(path.join(DATA_DIR, 'remote-access.json')) };
  return remoteCfgCache.cfg;
}
const loginGuard = createLoginGuard();
const handleMobile = createMobileApi({ getState: () => state, groupAgents, publicLive, sendJson });

const server = http.createServer(async (req, res) => {
  try {
    const remoteCfg = remoteConfig();
    const remote = isRemoteRequest(req, remoteCfg);
    if (remote) {
      const remotePath = new URL(req.url, 'http://remote.invalid').pathname;
      if (!remoteRouteAllowed(req.method, remotePath) || !remoteMutationOk(req, remoteCfg)) return sendJson(res, 403, { error: '手机远程只开放看群、换群和发消息' });
      if (req.method === 'POST' && remotePath === '/api/m/login') {
        const result = loginGuard.check(remoteCfg, (await readJsonBody(req))?.key);
        if (!result.ok) return sendJson(res, result.status, { error: result.error });
        res.setHeader('Set-Cookie', sessionCookie(remoteCfg));
        return sendJson(res, 200, { ok: true });
      }
      if (!hasSession(req, remoteCfg)) {
        if (remotePath.startsWith('/api/')) return sendJson(res, 401, { error: '登录过期了，重新输一次密钥' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(LOGIN_PAGE);
      }
    } else if (!validLocalRequest(req)) return sendJson(res, 403, { error: '仅允许本机同源 JSON 请求' });
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = url.pathname;
    if (pathname.startsWith('/api/m/') && handleMobile(req, res, url)) return;
    if (storageFailure && req.method !== 'GET') return sendJson(res, 503, { error: storageFailure.message });
    if (TEST_MODE && ['/api/chat/send', '/api/notion/undo', '/api/settings/notion', '/api/agents/fetch-models', '/api/agents/refresh-models', '/api/cli-login'].includes(pathname)) return sendJson(res, 403, { error: '测试模式禁止外部调用' });

    if (req.method === 'GET' && pathname === '/api/runtime/status') {
      const approvals = [...notionApprovals.values()];
      const groupIds = new Set([...liveRuns.keys(), ...approvals.map(a => a.groupId), ...state.groups.filter(g => withDocumentLease.isBusy(g.id)).map(g => g.id)]);
      const activeRuns = [...groupIds].map(groupId => {
        const run = liveRuns.get(groupId);
        return { groupId, running: Boolean(run?.running || withDocumentLease.isBusy(groupId)), documentBusy: withDocumentLease.isBusy(groupId), thinkingCount: run?.thinking?.size || 0, approvalsCount: approvals.filter(a => a.groupId === groupId).length };
      });
      return sendJson(res, 200, { ok: true, pid: process.pid, activeRuns, pendingApprovals: approvals.length, storageError: storageFailure?.message || null, cli: cliSelections });
    }

    // 1. Bootstrap state & context summary
    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const { cliStatuses, codexModels, vendorPresets } = bootstrapMetadata.get();
      for (const g of state.groups) freeTalkConfig(g);
      notifySettings();
      notionWriteSettings();
      const group = state.groups.find(g => g.id === state.activeGroupId) || state.groups[0];
      const contextSummary = group ? computeContextSummary(group, groupAgents(group)) : null;
      return sendJson(res, 200, {
        state,
        agents: groupAgents(group),
        capabilities: { chatAttachments: true, promptPreview: true },
        cliStatuses,
        codexModels,
        vendorPresets,
        contextSummary,
        live: group ? publicLive(group) : { running: false }
      });
    }

    if (req.method === 'POST' && ['/api/agents/refresh-models', '/api/agents/fetch-models'].includes(pathname)) {
      const body = await readJsonBody(req);
      body.apiKey = suppliedSecret(body.apiKey);
      const previewOnly = pathname.endsWith('/fetch-models');
      const agent = previewOnly ? { type: 'custom-api' } : state.agents.find(a => a.id === body.agentId);
      if (!agent) return sendJson(res, 404, { error: '通道不存在' });
      // Never attach a draft endpoint's catalog to a different saved endpoint.
      if (!previewOnly && agent.type === 'custom-api' && ((body.baseUrl !== undefined && String(body.baseUrl).trim() !== String(agent.baseUrl || '').trim()) || (body.apiKey !== undefined && String(body.apiKey).trim() !== String(agent.apiKey || '').trim()))) {
        return sendJson(res, 409, { error: '接口地址或密钥有未保存修改，请先保存通道设置，再刷新模型；草稿保留。' });
      }
      try {
        if (previewOnly) {
          const result = await refreshAgentModels({ agent, baseUrl: body.baseUrl, apiKey: body.apiKey });
          return sendJson(res, 200, { ok: true, ...result });
        }
        return sendJson(res, 200, { ok: true, ...(await refreshSavedModels(agent.id)) });
      } catch (e) {
        return sendJson(res, 502, { error: e.message });
      }
    }

    // 接入卡的「重新检查」：立刻重新找一遍本机工具和登录状态
    if (req.method === 'POST' && pathname === '/api/env-check') {
      const { cliStatuses } = await bootstrapMetadata.refresh();
      return sendJson(res, 200, { cliStatuses });
    }

    // 2. Launch CLI login in a terminal window (macOS Terminal / Windows 命令行窗口)
    if (req.method === 'POST' && pathname === '/api/cli-login') {
      await refreshCliPaths();
      const { cliType } = await readJsonBody(req);
      launchTerminalLogin(cliType);
      return sendJson(res, 200, { ok: true, message: `已打开终端运行 ${cliType} 登录，完成后返回刷新即可。` });
    }

    // 3. Create / Switch Group
    if (req.method === 'POST' && pathname === '/api/groups') {
      const { name } = await readJsonBody(req);
      const grp = createInitialGroup(name || `新群聊 ${state.groups.length + 1}`);
      state.groups.unshift(grp);
      state.activeGroupId = grp.id;
      saveState(state);
      return sendJson(res, 200, {
        ok: true,
        group: grp,
        agents: groupAgents(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp))
      });
    }

    if (req.method === 'POST' && pathname === '/api/groups/instances') {
      const { groupId, baseAgentId, startSeq } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const start = parseStartSeq(startSeq);
      if (start === false) return sendJson(res, 400, { error: '起始楼层要填正整数，留空表示从现在开始' });
      const historyMode = start ? 'from-seq' : 'from-now';
      if (liveRuns.get(grp.id)?.running || publicApprovals(grp.id).length) return sendJson(res, 409, { error: '请等本群回复及审批结束后添加成员' });
      if (!['chatgpt', 'chatgpt-api', 'claude', 'gemini'].includes(baseAgentId)) return sendJson(res, 400, { error: '不支持的成员' });
      const base = state.agents.find(a => a.id === baseAgentId);
      if (!base) return sendJson(res, 404, { error: '成员不存在' });
      const handles = new Set([...groupAgents(grp), ...(grp.agentInstances || [])].flatMap(a => [a.handle, ...(a.previousHandles || [])]).map(h => h.toLowerCase()));
      let n = 2;
      while (handles.has(`${base.handle}-${n}`.toLowerCase())) n++;
      const instance = { id: 'instance_' + crypto.randomUUID(), baseAgentId, handle: `${base.handle}-${n}`, name: `${base.name} · ${n}`, defaultModel: base.defaultModel, defaultEffort: base.defaultEffort, historyMode, ...(start ? { startSeq: start } : {}), createdAt: new Date().toISOString(), shortLabel: `${base.handle === 'chatgpt-api' || baseAgentId === 'chatgpt-api' ? 'API' : base.handle === 'ChatGPT' ? 'GPT' : base.handle.slice(0, 3)}·${n}` };
      instance.color = instanceColor(instance.id);
      (grp.agentInstances ||= []).push(instance);
      grp.agentStates ||= {};
      // Private sessions are always new; public catch-up is an explicit choice.
      grp.agentStates[instance.id] = { sessionId: null, lastReadSeq: start ? Math.min(start - 1, latestSeqOf(grp)) : latestSeqOf(grp), apiHistory: [] };
      saveState(state);
      const agents = groupAgents(grp);
      return sendJson(res, 200, { ok: true, group: grp, agents, agent: agents.find(a => a.id === instance.id), contextSummary: computeContextSummary(grp, agents) });
    }

    if (req.method === 'POST' && ['/api/groups/instances/rename', '/api/groups/instances/remove'].includes(pathname)) {
      const { groupId, agentId, handle } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      if (liveRuns.get(grp.id)?.running || publicApprovals(grp.id).length) return sendJson(res, 409, { error: '请等本群回复及审批结束后管理成员' });
      const instance = grp.agentInstances?.find(a => a.id === agentId && !a.removedAt);
      if (!instance) return sendJson(res, 404, { error: '独立 AI 不存在或已移除' });
      if (pathname.endsWith('/rename')) {
        const name = typeof handle === 'string' ? handle.trim().replace(/^@/, '') : '';
        if (!/^[a-zA-Z0-9_\p{Script=Han}-]{1,32}$/u.test(name) || ['all', '全员'].includes(name.toLowerCase())) {
          return sendJson(res, 400, { error: '成员名需为 1–32 个中文、英文字母、数字、下划线或连字符，不能使用 all / 全员' });
        }
        const others = [...state.agents, ...(grp.agentInstances || [])].filter(a => a.id !== agentId);
        if (others.some(a => [a.handle, a.id, ...(a.previousHandles || [])].some(h => h.toLowerCase() === name.toLowerCase()))) {
          return sendJson(res, 400, { error: '该名字已被其他成员或历史成员使用' });
        }
        instance.previousHandles = [...new Set([...(instance.previousHandles || []), instance.handle])];
        instance.handle = name;
        instance.name = name;
        // Keep the stable short label; the complete current name is in its tooltip.
      } else {
        // Retire rather than erase: old messages, costs and private session metadata remain recoverable.
        instance.removedAt = new Date().toISOString();
        if (grp.freeTalk) {
          grp.freeTalk.participants = (grp.freeTalk.participants || []).filter(id => id !== agentId);
          if (grp.freeTalk.maxPerAgent) delete grp.freeTalk.maxPerAgent[agentId];
        }
      }
      saveState(state);
      const agents = groupAgents(grp);
      return sendJson(res, 200, { ok: true, group: grp, agents, contextSummary: computeContextSummary(grp, agents) });
    }

    if (req.method === 'POST' && pathname === '/api/groups/select') {
      const { groupId } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      state.activeGroupId = grp.id;
      saveState(state);
      return sendJson(res, 200, {
        ok: true,
        group: grp,
        agents: groupAgents(grp),
        live: publicLive(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp))
      });
    }

    if (req.method === 'POST' && pathname === '/api/groups/rename') {
      const { groupId, name } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      if (typeof name !== 'string' || !name.trim()) return sendJson(res, 400, { error: '请输入对话名称' });
      grp.name = name.trim();
      saveState(state);
      return sendJson(res, 200, { ok: true, name: grp.name });
    }

    if (req.method === 'POST' && pathname === '/api/groups/delete') {
      const { groupId } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      if (withDocumentLease.isBusy(groupId)) return sendJson(res, 409, { error: '这个群正在撤回 Notion 写入，请完成后再删除' });
      if (liveRuns.get(groupId)?.running) return sendJson(res, 409, { error: '这个群还在回复，请停止并等本轮结束后再删除' });
      state.groups = state.groups.filter(g => g.id !== groupId);
      if (!state.groups.length) state.groups.push(createInitialGroup());
      if (state.activeGroupId === groupId) state.activeGroupId = state.groups[0].id;
      saveState(state);
      try { fs.rmSync(path.join(GROUPS_DIR, grp.id), { recursive: true, force: true }); }
      catch { return sendJson(res, 200, { ok: true, message: '群聊已删除，残留文档清理失败，请检查磁盘权限。' }); }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/prompt-presets/save') {
      const { id, title, content } = await readJsonBody(req);
      if (typeof title !== 'string' || !title.trim() || typeof content !== 'string' || !content.trim()) {
        return sendJson(res, 400, { error: '名称和提示词都不能为空' });
      }
      if (!Array.isArray(state.promptPresets)) state.promptPresets = [];
      let preset = id ? state.promptPresets.find(p => p.id === id) : null;
      if (id && !preset) return sendJson(res, 404, { error: '预设不存在' });
      if (!preset) { preset = { id: crypto.randomUUID() }; state.promptPresets.push(preset); }
      preset.title = title.trim();
      preset.content = content;
      saveState(state);
      return sendJson(res, 200, { ok: true, promptPresets: state.promptPresets });
    }

    if (req.method === 'POST' && pathname === '/api/prompt-presets/delete') {
      const { id } = await readJsonBody(req);
      state.promptPresets = (state.promptPresets || []).filter(p => p.id !== id);
      saveState(state);
      return sendJson(res, 200, { ok: true, promptPresets: state.promptPresets });
    }

    // 4. Reset single AI or all AI sessions in current group
    if (req.method === 'POST' && pathname === '/api/groups/reset-agent') {
      const { groupId, agentId, startSeq } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      if (liveRuns.get(grp.id)?.running) return sendJson(res, 409, { error: '请先立即叫停并等待本群回复全部结束，再重开会话', code: 'RUN_ACTIVE' });
      const start = parseStartSeq(startSeq);
      if (start === false) return sendJson(res, 400, { error: '起始楼层要填正整数，留空表示从现在开始' });
      const latestSeq = grp.messages.length > 0 ? grp.messages[grp.messages.length - 1].seq : 0;

      if (agentId === 'all') {
        for (const a of groupAgents(grp)) {
          grp.agentStates[a.id] = { sessionId: null, lastReadSeq: latestSeq, apiHistory: [] };
        }
      } else {
        grp.agentStates[agentId] = { sessionId: null, lastReadSeq: latestSeq, apiHistory: [] };
      }

      const targetAgent = groupAgents(grp).find(a => a.id === agentId);
      const sysSeq = grp.nextSeq++;
      grp.messages.push({
        id: 'msg_' + Date.now(),
        seq: sysSeq,
        role: 'system',
        senderName: '系统通知',
        content: agentId === 'all'
          ? `已为全员开启新对话，个人工具上下文已清空，${start ? `下次从 #${Math.min(start, sysSeq)} 开始读` : `游标移至 #${sysSeq}`}。`
          : `已为 @${targetAgent?.handle || agentId} 开启新对话，个人会话与工具上下文已清空，${start ? `下次从 #${Math.min(start, sysSeq)} 开始读` : `游标移至 #${sysSeq}`}。`,
        createdAt: new Date().toISOString(),
        ignored: true
      });
      const cursor = start ? Math.min(start - 1, sysSeq) : sysSeq;

      if (agentId === 'all') {
        for (const a of groupAgents(grp)) grp.agentStates[a.id].lastReadSeq = cursor;
      } else {
        grp.agentStates[agentId].lastReadSeq = cursor;
      }

      saveState(state);
      return sendJson(res, 200, {
        ok: true,
        group: grp,
        agents: groupAgents(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp))
      });
    }

    // 5. Toggle message ignored flag
    if (req.method === 'POST' && pathname === '/api/messages/toggle-ignore') {
      const { groupId, seq } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const msg = grp.messages.find(m => m.seq === Number(seq));
      if (msg) msg.ignored = !msg.ignored;
      saveState(state);
      return sendJson(res, 200, {
        ok: true,
        group: grp,
        agents: groupAgents(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp))
      });
    }

    // 5b. 一段楼层一起隐身 / 恢复可见（系统通知和报错本来就不给 AI 看，不动）
    if (req.method === 'POST' && pathname === '/api/messages/ignore-range') {
      const { groupId, from, to, ignored } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const a = parseStartSeq(from), b = parseStartSeq(to);
      if (!a || !b) return sendJson(res, 400, { error: '起止楼层都要填正整数' });
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      let changed = 0;
      for (const m of grp.messages) {
        if (m.seq < lo || m.seq > hi || ['system', 'error'].includes(m.role) || !!m.ignored === !!ignored) continue;
        m.ignored = !!ignored;
        changed++;
      }
      saveState(state);
      return sendJson(res, 200, { ok: true, changed, group: grp, agents: groupAgents(grp), contextSummary: computeContextSummary(grp, groupAgents(grp)) });
    }

    // 6. Add or update Agent config (supports updating ChatGPT API Key, cleanPrompt toggle, systemPrompts, or adding new API agent)
    if (req.method === 'POST' && pathname === '/api/agents') {
      const body = await readJsonBody(req);
      const validHttpUrl = raw => {
        try { const u = new URL(raw); return u.protocol === 'http:' || u.protocol === 'https:'; }
        catch { return false; }
      };
      const validModelsType = value => typeof value === 'string' || (Array.isArray(value) && value.every(x => typeof x === 'string'));

      if (body.id !== undefined) {
        if (typeof body.id !== 'string' || !body.id.trim()) return sendJson(res, 400, { error: '通道 ID 无效' });
        const index = state.agents.findIndex(a => a.id === body.id);
        if (index < 0) return sendJson(res, 404, { error: '通道不存在' });
        for (const field of ['baseUrl', 'apiKey', 'systemPrompt', 'name']) {
          if (body[field] !== undefined && typeof body[field] !== 'string') return sendJson(res, 400, { error: `${field} 必须为文本` });
        }
        if (body.cleanPrompt !== undefined && typeof body.cleanPrompt !== 'boolean') return sendJson(res, 400, { error: 'cleanPrompt 必须为布尔值' });
        if (body.clearApiKey !== undefined && typeof body.clearApiKey !== 'boolean') return sendJson(res, 400, { error: 'clearApiKey 必须为布尔值' });
        if (body.models !== undefined && (!validModelsType(body.models) || !modelIds(body.models).length)) {
          return sendJson(res, 400, { error: '每个通道至少保留一个有效模型' });
        }
        const nextAgents = structuredClone(state.agents);
        const existing = nextAgents[index];
        if (body.baseUrl !== undefined) {
          const baseUrl = body.baseUrl.trim();
          if (existing.type === 'custom-api' && !baseUrl) return sendJson(res, 400, { error: '接口地址不能为空' });
          if (baseUrl && !validHttpUrl(baseUrl)) return sendJson(res, 400, { error: '接口地址格式无效' });
          existing.baseUrl = baseUrl;
        }
        if (body.clearApiKey === true) existing.apiKey = '';
        else if (suppliedSecret(body.apiKey)) existing.apiKey = suppliedSecret(body.apiKey);
        if (body.models !== undefined) editModelList(existing, body.models);
        if (body.name !== undefined && body.name.trim()) existing.name = body.name.trim();
        if (body.systemPrompt !== undefined) existing.systemPrompt = body.systemPrompt;
        if (body.cleanPrompt !== undefined) existing.cleanPrompt = body.cleanPrompt;
        saveState({ ...state, agents: nextAgents });
        state.agents = nextAgents;
        return sendJson(res, 200, { ok: true, agents: state.agents });
      }

      for (const field of ['handle', 'name', 'baseUrl', 'apiKey', 'systemPrompt', 'color', 'effort', 'model']) {
        if (body[field] !== undefined && typeof body[field] !== 'string') return sendJson(res, 400, { error: `${field} 必须为文本` });
      }
      if (body.models !== undefined && !validModelsType(body.models)) return sendJson(res, 400, { error: 'models 必须为模型列表' });

      const rawHandle = body.handle ?? body.name;
      const handle = (rawHandle !== undefined ? rawHandle : 'CustomAI').replace(/^@/, '').trim();
      if (!handle) return sendJson(res, 400, { error: '成员标识不能为空' });
      if (state.agents.some(a => [a.handle, a.id].some(h => String(h).toLowerCase() === handle.toLowerCase()))) return sendJson(res, 400, { error: `已经有叫 ${handle} 的通道了` });
      const baseUrl = (body.baseUrl ?? 'https://api.openai.com/v1').trim();
      if (!baseUrl || !validHttpUrl(baseUrl)) return sendJson(res, 400, { error: '接口地址格式无效' });

      const modelsList = body.models !== undefined ? modelIds(body.models) : body.model !== undefined ? modelIds([body.model]) : [];
      if (!modelsList.length) return sendJson(res, 400, { error: '每个通道至少保留一个模型' });

      let id = 'api_' + handle.toLowerCase().replace(/[^a-z0-9]/g, '_') + '_' + Date.now().toString(36).slice(-3);
      if (state.agents.some(a => a.id === id)) id += '_' + crypto.randomUUID().slice(0, 4);
      const newAgent = {
        id,
        handle,
        name: body.name?.trim() || `${handle} (API)`,
        type: 'custom-api',
        isSubscription: false,
        cleanPrompt: true,
        avatar: handle.slice(0, 1).toUpperCase(),
        color: body.color || '#8b5cf6',
        baseUrl,
        apiKey: suppliedSecret(body.apiKey) || '',
        defaultModel: modelsList[0],
        defaultEffort: body.effort || 'high',
        models: modelsList,
        efforts: ['low', 'medium', 'high', 'xhigh'],
        systemPrompt: body.systemPrompt || `你是群聊中的 @${handle}。请直接用中文简洁回答。`
      };
      const nextAgents = [...state.agents, newAgent];
      saveState({ ...state, agents: nextAgents });
      state.agents = nextAgents;
      return sendJson(res, 200, { ok: true, agent: newAgent, agents: state.agents });
    }

    // 换接入：官方 ⇄ 百炼这类备用接入整套互换；各群里这个通道记的档位改成新的默认模型
    if (req.method === 'POST' && pathname === '/api/agents/swap-provider') {
      const { id } = await readJsonBody(req);
      const index = state.agents.findIndex(a => a.id === id);
      if (index < 0) return sendJson(res, 404, { error: '通道不存在' });
      if (state.groups.some(g => liveRuns.get(g.id)?.running)) return sendJson(res, 409, { error: '还有 AI 在回复，等说完再换' });
      let swapped;
      try { swapped = swapAgentProvider(state.agents[index]); }
      catch (e) { return sendJson(res, e.status || 400, { error: e.message }); }
      const nextAgents = state.agents.map((a, i) => i === index ? swapped : a);
      const nextGroups = state.groups.map(g => {
        const st = g.agentStates?.[id];
        if (!st?.lastModel) return g;
        return { ...g, agentStates: { ...g.agentStates, [id]: { ...st, lastModel: swapped.defaultModel } } };
      });
      saveState({ ...state, agents: nextAgents, groups: nextGroups });
      state.agents = nextAgents;
      // 存盘成功后原地改，别处拿着的群对象不失效
      for (const g of state.groups) if (g.agentStates?.[id]?.lastModel) g.agentStates[id].lastModel = swapped.defaultModel;
      return sendJson(res, 200, { ok: true, message: `@${swapped.handle} 改走${swapped.providerLabel || '另一套接入'}了`, agents: state.agents });
    }

    // Batch update agents config (from the unified API & Prompt Purification modal)
    if (req.method === 'POST' && pathname === '/api/agents/batch-update') {
      const body = await readJsonBody(req);
      const agents = batchAgentSettings(state.agents, body);
      const candidate = { ...state, agents };
      saveState(candidate);
      state.agents = agents;
      return sendJson(res, 200, { ok: true, agents });
    }

    // 6a. 跑完提醒：事件流（网页常开一条连接，服务器借此也知道网页在不在）
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      eventClients.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
      req.on('close', () => { clearInterval(ping); eventClients.delete(res); });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/settings/notify') {
      const { enabled, sound, test, mac } = await readJsonBody(req);
      const cfg = notifySettings();
      if (typeof enabled === 'boolean') cfg.enabled = enabled;
      if (typeof sound === 'boolean') cfg.sound = sound;
      saveState(state);
      // 网页没拿到浏览器通知权限时，请服务端代发
      if (mac && cfg.enabled && mac.title) macNotify(String(mac.title).slice(0, 120), String(mac.body || '').slice(0, 300), cfg.sound);
      if (test === 'mac') macNotify('群聊工作台 · 测试', '网页关着时，跑完就是这样提醒你', cfg.sound);
      return sendJson(res, 200, { ok: true, notify: cfg });
    }

    // 6c. Notion 写入：审批、撤回、「写前先问我」开关
    if (req.method === 'POST' && pathname === '/api/notion/approval') {
      const { id, approve } = await readJsonBody(req);
      const item = notionApprovals.get(id);
      if (!item) return sendJson(res, 200, { ok: false, error: '这条请求已经过期或处理过了' });
      item.resolve(approve ? 'approve' : 'reject');
      const grp = state.groups.find(g => g.id === item.groupId);
      return sendJson(res, 200, { ok: true, live: grp ? publicLive(grp) : null });
    }
    if (req.method === 'POST' && pathname === '/api/notion/undo') {
      const { groupId, msgId, force } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const msg = grp.messages.find(m => m.id === msgId);
      if (!msg) return sendJson(res, 404, { error: '找不到这条消息' });
      if (TEST_MODE) return sendJson(res, 403, { error: '测试模式禁止 Notion 操作' });
      const pageIds = [...new Set((msg.meta?.notionWrites || []).filter(w => !w.undone && w.undoable).map(w => w.pageId))].sort();
      const lockPages = index => index === pageIds.length ? undoNotionWrites(grp, msg, Boolean(force)) : withNotionPageLease(pageIds[index], () => lockPages(index + 1));
      const r = await withDocumentLease(grp.id, () => {
        if (!state.groups.includes(grp)) throw new Error('群聊已失效');
        return notionTokenContext.run(grp.notionConfig?.token || getNotionToken(), () => lockPages(0));
      });
      saveState(state);
      return sendJson(res, 200, { ...r, group: grp });
    }
    if (req.method === 'POST' && pathname === '/api/settings/notion-write') {
      const { confirm } = await readJsonBody(req);
      const cfg = notionWriteSettings();
      if (typeof confirm === 'boolean') cfg.confirm = confirm;
      saveState(state);
      return sendJson(res, 200, { ok: true, notionWrite: cfg });
    }

    // 6b. Notion 集成密钥（API 通道读 Notion 用）：保存并测试
    if (req.method === 'POST' && pathname === '/api/settings/notion') {
      const { token, clear } = await readJsonBody(req);
      if (clear) state.notionToken = '';
      else if (suppliedSecret(token)) state.notionToken = suppliedSecret(token);
      saveState(state);
      if (!getNotionToken()) return sendJson(res, 200, { ok: true, configured: false });
      try {
        const r = await notionSearch('');
        return sendJson(res, 200, { ok: true, configured: true, visibleCount: r.items.length, sample: r.items.slice(0, 5).map(x => x.title) });
      } catch (e) {
        return sendJson(res, 200, { ok: false, configured: true, error: e.message });
      }
    }

    // Read-only size preview: no message, read cursor, CLI or external request is created.
    if (req.method === 'POST' && pathname === '/api/chat/preview') {
      const { groupId, content, selectedAgentIds, replyToSeq, attachments: rawAttachments } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === groupId);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const text = String(content || '').trim();
      if (text.startsWith('/')) return sendJson(res, 200, { members: [], large: false });
      const roster = groupAgents(grp);
      let attachments;
      try { attachments = normalizeChatAttachments(rawAttachments); } catch (error) { return sendJson(res, 400, { error: error.message }); }
      let targets = parseMentionSequence(text, grp);
      if (grp.freeTalk?.enabled) targets = [...targets, ...roster.filter(a => grp.freeTalk.participants?.includes(a.id))];
      if (!targets.length) targets = roster.filter(a => a.id === selectedAgentIds?.[0]);
      const preview = { ...grp, messages: [...grp.messages, { seq: grp.nextSeq, role: 'user', content: text, attachments, meta: { replyToSeq: Number(replyToSeq) || undefined } }] };
      const members = [...new Map(targets.map(a => [a.id, a])).values()].map(agent => {
        const increment = buildIncrementalPrompt({ group: preview, agent, agentState: grp.agentStates?.[agent.id] || {}, upToSeq: grp.nextSeq });
        return { handle: agent.handle, tokens: increment.promptTokensEst, unreadCount: increment.unreadCount };
      });
      return sendJson(res, 200, { members, large: members.some(m => m.tokens >= 64000) });
    }

    // 7. Send Message & Dispatch to @Mentioned AI(s)
    if (req.method === 'POST' && pathname === '/api/chat/send') {
      const { groupId, content, selectedAgentIds, modelOverrides, effortOverrides, replyToSeq, attachments: bodyAttachments } = await readJsonBody(req);
      const rawAttachments = remote ? undefined : bodyAttachments; // 手机远程不收附件
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });

      const text = (content || '').trim();
      let attachments;
      try { attachments = normalizeChatAttachments(rawAttachments); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      if (!text && !attachments.length) return sendJson(res, 400, { error: '消息不能为空' });
      if (attachments.length && text.startsWith('/')) return sendJson(res, 400, { error: '附件不能和斜杠指令一起发送' });
      if (liveRuns.get(grp.id)?.controller.signal.aborted) {
        return sendJson(res, 409, { error: '正在叫停，请等状态条消失后再发送' });
      }

      // Slash command `/new @AI` or `/reset @AI`
      const resetMatch = text.match(/^\/(?:new|reset)\s+@?(\S+)/i);
      if (resetMatch) {
        if (liveRuns.get(grp.id)?.running) return sendJson(res, 409, { error: '请先立即叫停并等待本群回复全部结束，再重开会话', code: 'RUN_ACTIVE' });
        const targetKey = resetMatch[1].toLowerCase();
        const latestSeq = grp.messages.length > 0 ? grp.messages[grp.messages.length - 1].seq : 0;
        if (targetKey === 'all' || targetKey === '全员') {
          for (const a of groupAgents(grp)) {
            grp.agentStates[a.id] = { sessionId: null, lastReadSeq: latestSeq, apiHistory: [] };
          }
          const sysSeq = grp.nextSeq++;
          grp.messages.push({
            id: 'msg_' + Date.now(),
            seq: sysSeq,
            role: 'system',
            senderName: '系统指令',
            content: `⚡ 已重置全员会话与个人工具上下文，游标移至 #${sysSeq}。`,
            createdAt: new Date().toISOString(),
            ignored: true
          });
          for (const a of groupAgents(grp)) grp.agentStates[a.id].lastReadSeq = sysSeq;
        } else {
          const targetAgent = groupAgents(grp).find(
            a => a.id.toLowerCase() === targetKey || a.handle.toLowerCase() === targetKey
          );
          if (!targetAgent) {
            return sendJson(res, 400, { error: `未找到名为 @${resetMatch[1]} 的 AI 成员` });
          }
          const sysSeq = grp.nextSeq++;
          grp.agentStates[targetAgent.id] = { sessionId: null, lastReadSeq: sysSeq, apiHistory: [] };
          grp.messages.push({
            id: 'msg_' + Date.now(),
            seq: sysSeq,
            role: 'system',
            senderName: '系统指令',
            content: `⚡ @${targetAgent.handle} 已开启全新对话，个人工具上下文已清空，游标移至 #${sysSeq}。`,
            createdAt: new Date().toISOString(),
            ignored: true
          });
        }
        saveState(state);
        return sendJson(res, 200, {
          ok: true,
          group: grp,
          agents: groupAgents(grp),
          contextSummary: computeContextSummary(grp, groupAgents(grp))
        });
      }

      // 认不出的 @（复制来的文字、角色名等）不拦，当普通文字发出，发完由前端提示一句（2026-11-15）
      const unknown = unresolvedMentions(text, groupAgents(grp));

      const referenced = replyToSeq == null ? null : grp.messages.find(m => m.seq === Number(replyToSeq) && !m.ignored && !['system', 'error'].includes(m.role));
      if (replyToSeq != null && !referenced) return sendJson(res, 400, { error: '被引用楼层不存在或已对 AI 隐身' });
      const targets = parseMentionSequence(text, grp);
      if (!targets.length) targets.push(...groupAgents(grp).filter(a => a.id === selectedAgentIds?.[0]));
      if (freeTalkConfig(grp).enabled) targets.push(...groupAgents(grp).filter(a => freeTalkConfig(grp).participants.includes(a.id)));
      for (const target of targets) {
        const requested = modelOverrides?.[target.id];
        if (requested && !target.models.includes(requested)) return sendJson(res, 409, { error: `@${target.handle} 的模型 ${requested} 已不在目录，请重新选择；本条尚未发送。` });
      }
      // Append user message as floor #N
      const userTokens = estimateTokens(text + formatChatAttachments(attachments));
      const userMsg = {
        id: 'msg_' + Date.now(),
        seq: grp.nextSeq++,
        role: 'user',
        senderName: '我',
        content: text,
        attachments,
        createdAt: new Date().toISOString(),
        ignored: false,
        meta: {
          outputTokens: userTokens,
          ...(referenced ? { replyToSeq: referenced.seq } : {})
        }
      };
      grp.messages.push(userMsg);
      saveState(state);

      // 按出现顺序取 @（允许重复）；没 @ 时由底部选中的通道回答
      const mentioned = parseMentionSequence(text, grp);
      const overrides = { model: modelOverrides || {}, effort: effortOverrides || {} };
      const cfg = freeTalkConfig(grp);
      const running = liveRuns.get(grp.id);

      if (running && running.running) {
        // 正在接力或讨论：这条当插话，下一棒能读到；@ 了谁就排进去
        running.overrides = overrides;
        if (running.mode === 'free') {
          running.priority.push(...mentioned);
          running.userInterjected = true;
        } else {
          const extra = mentioned.length ? mentioned : [];
          running.queue.push(...extra);
          running.relayTotal += extra.length;
        }
      } else if (cfg.enabled) {
        const lv = {
          running: true, controller: new AbortController(), mode: 'free', round: 0, thinking: new Set(), skippedRound: new Set(),
          spoken: {}, priority: [...mentioned], apiCostUsd: 0, costCap: Number(cfg.costCap) || 1,
          stopping: false, userInterjected: false, overrides, startedAt: Date.now(), startSeq: userMsg.seq
        };
        liveRuns.set(grp.id, lv);
        runContext.run(lv.controller.signal, () => runFreeTalk(grp)).catch(e => console.error('free talk error:', e));
      } else {
        let queue = mentioned;
        if (!queue.length && Array.isArray(selectedAgentIds)) {
          queue = selectedAgentIds.map(id => groupAgents(grp).find(a => a.id === id)).filter(Boolean).slice(0, 1);
        }
        if (queue.length) {
          const lv = {
            running: true, controller: new AbortController(), mode: 'relay', thinking: new Set(), queue: [...queue],
            relayDone: 0, relayTotal: queue.length, stopping: false, overrides, startedAt: Date.now(), startSeq: userMsg.seq
          };
          liveRuns.set(grp.id, lv);
          runContext.run(lv.controller.signal, () => runRelay(grp)).catch(e => console.error('relay error:', e));
        }
      }

      return sendJson(res, 200, {
        ok: true,
        group: grp,
        agents: groupAgents(grp),
        live: publicLive(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp)),
        ...(unknown.length ? { unknownMentions: unknown } : {})
      });
    }

    // 7b. 实时进度：前端在接力 / 讨论进行时每秒来取一次
    if (req.method === 'GET' && pathname === '/api/groups/live') {
      const gid = url.searchParams.get('groupId') || state.activeGroupId;
      const grp = state.groups.find(g => g.id === gid);
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const revision = groupRevision(grp);
      const live = publicLive(grp);
      if (url.searchParams.get('since') === revision) {
        return sendJson(res, 200, { ok: true, unchanged: true, revision, live });
      }
      return sendJson(res, 200, {
        ok: true,
        revision,
        group: liveGroupPayload(grp),
        agents: groupAgents(grp),
        live: publicLive(grp),
        contextSummary: computeContextSummary(grp, groupAgents(grp))
      });
    }

    // 7c. 自由讨论设置（开关、参与者、每人上限、花费上限）
    if (req.method === 'POST' && pathname === '/api/groups/freetalk') {
      const { groupId, enabled, participants, maxPerAgent, costCap } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      const cfg = freeTalkConfig(grp);
      if (Array.isArray(participants)) cfg.participants = participants.filter(id => groupAgents(grp).some(a => a.id === id));
      if (maxPerAgent && typeof maxPerAgent === 'object') {
        for (const [id, n] of Object.entries(maxPerAgent)) {
          const v = Math.max(1, Math.min(50, Math.round(Number(n) || 5)));
          cfg.maxPerAgent[id] = v;
        }
      }
      if (costCap !== undefined) cfg.costCap = Math.max(0.01, Math.min(100, Number(costCap) || 1));
      if (typeof enabled === 'boolean') {
        cfg.enabled = enabled;
        const lv = liveRuns.get(grp.id);
        if (!enabled && lv && lv.mode === 'free') lv.stopping = true;
      }
      saveState(state);
      return sendJson(res, 200, { ok: true, group: grp, live: publicLive(grp) });
    }

    // 7d. 停下：默认说完当前一棒 / 一轮；immediate 中断当前回复并取消后续排队。
    if (req.method === 'POST' && pathname === '/api/groups/stop') {
      const { groupId, immediate } = await readJsonBody(req);
      const grp = state.groups.find(g => g.id === (groupId || state.activeGroupId));
      if (!grp) return sendJson(res, 404, { error: '群聊不存在' });
      stopRun(grp, immediate === true);
      return sendJson(res, 200, { ok: true, group: grp, live: publicLive(grp) });
    }

    if (req.method === 'GET' && /^\/avatars\/[a-z]+\.svg$/.test(pathname)) {
      if (serveStaticFile(res, path.join(__dirname, 'public', 'avatars'), pathname.slice('/avatars/'.length), { cacheControl: 'public, max-age=86400' })) return;
      return sendJson(res, 404, { error: '头像不存在' });
    }

    if (req.method === 'GET' && (pathname === '/next' || pathname.startsWith('/next/'))) {
      res.writeHead(302, { Location: '/' });
      return res.end();
    }

    // 手机页：外网打开根路径就是手机页；本机用 /m 预览
    if (req.method === 'GET' && (pathname === '/m' || (remote && (pathname === '/' || pathname === '/index.html')))) {
      if (serveStaticFile(res, path.join(__dirname, 'public-next'), 'mobile.html', { cacheControl: 'no-cache' })) return;
      return sendJson(res, 404, { error: '手机页还没构建，请先构建 frontend-next' });
    }

    // Serve built React UI (`public-next/`) as default entry
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      if (serveStaticFile(res, path.join(__dirname, 'public-next'), 'index.html', { cacheControl: 'no-cache' })) return;
      return sendJson(res, 404, { error: '前端资源不存在，请先构建 frontend-next' });
    }

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      if (serveStaticFile(res, path.join(__dirname, 'public-next'), pathname.slice(1))) return;
    }

    res.writeHead(404);
    res.end('Not Found');
  } catch (err) {
    console.error('Server error:', err);
    sendJson(res, err.status || 500, { error: err.message || 'Internal Server Error', ...(err.incomplete ? { incomplete: true } : {}) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[multi-ai-group] 多 AI 群聊工作台已启动: http://127.0.0.1:${PORT}`);
  // agy 会随 Gemini.app 自动更新、加型号和档位，启动后在后台读一次 `agy models`，失败就沿用存档里的
  if (!TEST_MODE && CLI_PATHS.agy) {
    setTimeout(() => refreshSavedModels('gemini')
      .then(r => console.log(`[agy] 型号与档位已刷新：${r.models.length} 个型号`))
      .catch(e => console.error('[agy] 启动时刷新型号失败：', e.message)), 3000);
  }
});
