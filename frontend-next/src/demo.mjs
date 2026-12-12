import { T } from './i18n.mjs';

const agents = [
  ['gpt', 'ChatGPT', '#4d8873', ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-astra'], ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']],
  ['chatgpt-api', 'ChatGPT-API', '#4d8873', ['gpt-6-astra', 'gpt-6.1-sol'], ['low', 'medium', 'high', 'xhigh', 'max']],
  ['claude', 'Claude', '#c78060', ['claude-opus-5-5', 'claude-sonnet-5-5'], ['low', 'medium', 'high', 'xhigh', 'max']],
  ['gemini', 'Gemini', '#7284bd', ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.8-flash'], ['low', 'medium', 'high', 'xhigh']],
  ['deepseek', 'DeepSeek', '#5276ba', ['deepseek-v4.1-flash', 'deepseek-v4-pro'], ['low', 'medium', 'high']],
  ['kimi', 'Kimi', '#6b7280', ['kimi-k3.1-pro', 'kimi-k3'], ['low', 'medium', 'high']],
  ['qwen', 'Qwen', '#6366f1', ['qwen3.8-max', 'qwen3.8-flash'], ['low', 'medium', 'high']],
].map(([id, handle, color, models, efforts]) => ({
  id,
  handle,
  color,
  type: ['gpt', 'claude', 'gemini'].includes(id) ? 'cli' : 'custom-api',
  isSubscription: ['gpt', 'claude', 'gemini'].includes(id),
  cleanPrompt: true,
  baseUrl: ['gpt', 'claude', 'gemini'].includes(id) ? '' : 'https://api.example.com/v1',
  models,
  defaultModel: models[0],
  efforts,
  systemPrompt: '',
}));

const content = `## 让每一轮讨论，都留下清楚的结论\n\n我们可以把协作分成三个层次：**先发散，再核对，最后做决定。**\n\n| 阶段 | 谁来做 | 留下什么 |\n| :--- | :--- | :--- |\n| 提出方向 | Claude | 候选方案与理由 |\n| 核对事实 | ChatGPT | 来源与风险 |\n| 形成共识 | 你 | 已定内容与下一步 |\n\n1. 先明确我们要解决的问题。\n\n2. 让每位参与者读到新增的内容，而不是重复整段历史。\n   - 保留相互独立的个人上下文。\n   - 在关键结论上引用具体楼层。\n\n3. 最后把确认过的结论放进整理区。\n\n> 好的协作，不是更多的发言，而是更少的遗漏。\n\n\`\`\`typescript\nconst nextStep = { owner: '我们', status: 'ready' };\nconsole.log(nextStep);\n\`\`\`\n`;
const contentEn = `## Make every round of discussion end in a clear conclusion\n\nWe can split the work into three layers: **diverge first, then check, then decide.**\n\n| Stage | Who | What it leaves behind |\n| :--- | :--- | :--- |\n| Propose directions | Claude | Options and reasons |\n| Check the facts | ChatGPT | Sources and risks |\n| Reach agreement | You | What's decided and what's next |\n\n1. Pin down the problem we're solving.\n\n2. Each participant reads only what's new, not the whole history again.\n   - Each keeps its own separate context.\n   - Key conclusions quote the exact message they rest on.\n\n3. Move confirmed conclusions into the notes panel.\n\n> Good collaboration isn't more talking, it's less left out.\n\n\`\`\`typescript\nconst nextStep = { owner: 'us', status: 'ready' };\nconsole.log(nextStep);\n\`\`\`\n`;

const groups = [
  {
    id: 'demo-a',
    name: T('一起把想法变成作品', 'Turning an idea into something real'),
    messages: [
      {
        id: 'u1',
        seq: 1,
        role: 'user',
        content: T('@Claude @ChatGPT 我想做一个安静、顺手的多 AI 协作空间。我们从哪里开始？', '@Claude @ChatGPT I want a calm, easy place where several AIs can work together. Where do we start?'),
        createdAt: '2026-11-09T09:30:00.000Z',
      },
      {
        id: 'a2',
        seq: 2,
        role: 'assistant',
        agentId: 'claude',
        createdAt: '2026-11-09T09:31:00.000Z',
        content: T(content, contentEn),
        meta: {
          model: 'claude-opus-5-5',
          effort: 'high',
          durationMs: 18400,
          costUsd: 0.034,
          unreadCount: 1,
          unreadFrom: 1,
          unreadTo: 1,
          usage: {
            inputTokens: 1200,
            cachedTokens: 900,
            contextTokens: 2450,
            contextDeltaTokens: 850,
            privateToolCalls: [
              { type: 'search', summary: T('核对已有讨论记录', 'Checked earlier discussion'), tokens: 120 },
              { type: 'read_file', summary: T('读取协作笔记结构', 'Read the shared notes layout'), tokens: 210 },
            ],
          },
        },
      },
      {
        id: 'a3',
        seq: 3,
        role: 'assistant',
        agentId: 'gpt',
        createdAt: '2026-11-09T09:32:00.000Z',
        content:
          T('我赞同这个方向。先把**草稿不会丢、切群不会串、读长回复不跳动**这三件事做好，再扩展协作能力。\n\n这条结论可以先放进「候选」，等你确认后再移到「已定」。', 'Agreed. First get three things right: **drafts never get lost, switching groups never mixes them up, and long replies don\'t jump while you read**. Then add more ways to collaborate.\n\nThis can go under "Proposed" for now, and move to "Decided" once you confirm.'),
        meta: {
          model: 'gpt-6.2-astra',
          effort: 'high',
          costUsd: 0.021,
          unreadCount: 2,
          unreadFrom: 1,
          unreadTo: 2,
          usage: {
            contextTokens: 3200,
            contextDeltaTokens: 3200,
            inputTokens: 2000,
            cachedTokens: 600,
          },
          durationMs: 12400,
        },
      },
    ],
    agentStates: { claude: { lastReadSeq: 2 }, gpt: { lastReadSeq: 3 } },
    freeTalk: {
      enabled: false,
      participants: ['gpt', 'claude', 'gemini', 'deepseek'],
      maxPerAgent: { gpt: 5, claude: 5, gemini: 5, deepseek: 5 },
      costCap: 1,
    },
  },
  {
    id: 'demo-b',
    name: T('周末的小项目', 'Weekend side project'),
    messages: [],
    agentStates: {},
    freeTalk: { enabled: false, participants: ['gpt', 'claude', 'gemini'], maxPerAgent: {}, costCap: 1 },
  },
];

const vendorPresets = [
  { vendor: 'DeepSeek', handle: 'DeepSeek', name: 'DeepSeek', color: '#5276ba', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-v4.1-flash', 'deepseek-v4-pro'] },
  { vendor: 'Kimi', handle: 'Kimi', name: 'Kimi', color: '#6b7280', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k3.1-pro', 'kimi-k3'] },
  { vendor: 'Qwen', handle: 'Qwen', name: 'Qwen', color: '#6366f1', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3.8-max', 'qwen3.8-flash'] },
  { vendor: 'GLM', handle: 'GLM', name: 'GLM', color: '#3b82f6', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-5.3', 'glm-5.2'] },
  { vendor: 'MiMo', handle: 'MiMo', name: T('小米 MiMo', 'Xiaomi MiMo'), color: '#f97316', baseUrl: 'https://api.xiaomimimo.com/v1', models: ['mimo-v2.6-pro', 'mimo-v2.6-flash'] },
  { vendor: '豆包', handle: 'Doubao', name: T('豆包方舟', 'Doubao Ark'), color: '#0ea5e9', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: ['doubao-seed-2-1-pro-260628'] },
];

const state = {
  groups,
  agents,
  activeGroupId: 'demo-a',
  promptPresets: [
    { id: 'p1', title: T('交叉核对', 'Cross-check'), content: T('请核对上面结论的依据，指出不确定的部分。', 'Check what the conclusion above rests on and point out anything uncertain.') },
    { id: 'p2', title: T('整理下一步', 'Next steps'), content: T('请把讨论整理成明确的下一步，保留待决定的问题。', 'Turn the discussion into clear next steps and keep the open questions.') },
  ],
  notify: { enabled: true, sound: false },
  notionWrite: { confirm: true },
};

// 演示里发消息后模拟「回复中」3 秒再出一条假回复，好看出排队、叫停这些回复中才有的东西
const demoRuns = {};
const demoLive = (id) => ({ running: Boolean(demoRuns[id]), ...(demoRuns[id] ? { mode: 'relay', relayTotal: 1, thinking: [] } : {}) });

export async function request(path, b) {
  await new Promise((r) => setTimeout(r, 50));
  const id = b?.groupId || new URL(path, 'http://demo').searchParams.get('groupId') || state.activeGroupId;
  let g = state.groups.find((x) => x.id === id);
  const groupAgents = (group) => [...state.agents, ...(group?.agentInstances || []).filter(instance => !instance.removedAt).flatMap(instance => {
    const base = state.agents.find(a => a.id === instance.baseAgentId);
    return base ? [{ ...base, ...instance }] : [];
  })];
  const buildContextSummary = (grp) => ({
    totalPublicTokens: 1800,
    totalGroupCostUsd: 0.055,
    perAgent: groupAgents(grp).map((a) => ({
      agentId: a.id,
      contextTokens: a.id === 'claude' ? 2450 : a.id === 'gpt' ? 3200 : null,
      totalInputTokens: a.id === 'claude' ? 1200 : a.id === 'gpt' ? 2000 : 0,
      totalOutputTokens: a.id === 'claude' ? 420 : a.id === 'gpt' ? 310 : 0,
    })),
    agents: [],
  });
  const response = () =>
    structuredClone({
      ok: true,
      group: g,
      agents: groupAgents(g),
      live: demoLive(g?.id),
      contextSummary: buildContextSummary(g),
    });

  if (path === '/api/bootstrap') {
    return {
      ...response(),
      state: structuredClone(state),
      capabilities: { chatAttachments: true },
      vendorPresets,
      cliStatuses: {
        codex: { ok: true, label: T('已登录订阅', 'Signed in (subscription)') },
        claude: { ok: true, label: T('已登录订阅', 'Signed in (subscription)') },
        gemini: { ok: true, label: T('agy 就绪', 'agy ready') },
      },
    };
  }
  if (path.includes('/live') || path.endsWith('/select')) return response();
  if (path === '/demo/tick') {
    g.messages.push({
      id: crypto.randomUUID(),
      seq: g.messages.length + 1,
      role: 'assistant',
      agentId: 'claude',
      createdAt: new Date().toISOString(),
      content: T('模拟更新：这是一条用于验证滚动、选中文字和展开状态的新消息。', 'Simulated update: a new message for checking scrolling, text selection and expanded state.'),
      meta: { model: 'claude-opus-5-5', effort: 'high', durationMs: 4200, costUsd: 0, usage: { contextTokens: 3200, contextDeltaTokens: 120, inputTokens: 800, cachedTokens: 600 } },
    });
    return response();
  }
  if (path === '/api/chat/send') {
    g.messages.push({
      id: crypto.randomUUID(),
      seq: g.messages.length + 1,
      role: 'user',
      createdAt: new Date().toISOString(),
      content: b.content,
      attachments: structuredClone(b.attachments || []),
      replyToSeq: b.replyToSeq,
    });
    const grp = g;
    clearTimeout(demoRuns[grp.id]);
    demoRuns[grp.id] = setTimeout(() => {
      delete demoRuns[grp.id];
      grp.messages.push({
        id: crypto.randomUUID(),
        seq: grp.messages.length + 1,
        role: 'assistant',
        agentId: 'gemini',
        createdAt: new Date().toISOString(),
        content: T(`（演示回复）收到：${String(b.content || '').slice(0, 40)}`, `(Demo reply) Got it: ${String(b.content || '').slice(0, 60)}`),
        meta: { model: 'gemini-4-neon', effort: 'high', durationMs: 3000, costUsd: 0 },
      });
    }, 3000);
    return response();
  }
  if (path === '/api/groups/stop') {
    clearTimeout(demoRuns[id]);
    delete demoRuns[id];
    return response();
  }
  if (path === '/api/groups/instances') {
    const base = state.agents.find(a => a.id === b.baseAgentId);
    if (!base) throw Error(T('成员不存在', 'That member no longer exists'));
    let n = 2;
    while ([...groupAgents(g), ...(g.agentInstances || [])].some(a => [a.handle, ...(a.previousHandles || [])].includes(`${base.handle}-${n}`))) n++;
    const instance = { id: 'instance_' + crypto.randomUUID(), baseAgentId: base.id, handle: `${base.handle}-${n}`, name: `${base.handle} · ${n}`, defaultModel: base.defaultModel, defaultEffort: 'high', historyMode: b.startSeq ? 'from-seq' : 'from-now', color: `hsl(${(n * 137) % 360} 40% 43%)`, shortLabel: `${base.handle.slice(0, 3)}·${n}` };
    (g.agentInstances ||= []).push(instance);
    g.agentStates[instance.id] = { sessionId: null, apiHistory: [], lastReadSeq: b.startSeq ? Math.min(Number(b.startSeq) - 1, g.messages.at(-1)?.seq || 0) : g.messages.at(-1)?.seq || 0 };
    return { ...response(), agent: groupAgents(g).find(a => a.id === instance.id) };
  }
  if (['/api/groups/instances/rename', '/api/groups/instances/remove'].includes(path)) {
    const instance = g.agentInstances?.find(a => a.id === b.agentId && !a.removedAt);
    if (!instance) throw Error(T('成员不存在', 'That member no longer exists'));
    if (path.endsWith('/rename')) {
      const name = String(b.handle || '').trim().replace(/^@/, '');
      if (!/^[a-zA-Z0-9_\p{Script=Han}-]{1,32}$/u.test(name) || ['all', '全员'].includes(name.toLowerCase())) throw Error(T('请输入有效成员名', 'Enter a valid member name'));
      if ([...state.agents, ...(g.agentInstances || [])].some(a => a.id !== instance.id && [a.handle, a.id, ...(a.previousHandles || [])].some(h => h.toLowerCase() === name.toLowerCase()))) throw Error(T('成员名已被使用', 'That name is already taken'));
      instance.previousHandles = [...new Set([...(instance.previousHandles || []), instance.handle])];
      instance.handle = name;
      instance.name = name;
    } else {
      instance.removedAt = new Date().toISOString();
      if (g.freeTalk) g.freeTalk.participants = (g.freeTalk.participants || []).filter(id => id !== instance.id);
    }
    return response();
  }
  if (path === '/api/agents/refresh-models') throw Error(T('演示模式不读取本机或在线模型目录；原模型列表已保留', "The demo doesn't load model lists. The current list is unchanged."));
  if (path.endsWith('/ignore-range')) {
    const [lo, hi] = [Number(b.from), Number(b.to)].sort((x, y) => x - y);
    let changed = 0;
    for (const m of g.messages) if (m.seq >= lo && m.seq <= hi && !['system', 'error'].includes(m.role) && !!m.ignored !== !!b.ignored) { m.ignored = !!b.ignored; changed++; }
    return { ...response(), changed };
  }
  if (path.endsWith('/toggle-ignore')) {
    const m = g.messages.find((x) => x.seq === b.seq);
    if (m) m.ignored = !m.ignored;
  }
  if (path.endsWith('/rename')) g.name = b.name;
  if (path.endsWith('/freetalk')) g.freeTalk = { ...g.freeTalk, ...b };
  if (path === '/api/prompt-presets/save') {
    if (b.id) {
      state.promptPresets = state.promptPresets.map((p) => (p.id === b.id ? { ...p, title: b.title, content: b.content } : p));
    } else {
      state.promptPresets.push({ id: crypto.randomUUID(), title: b.title, content: b.content });
    }
    return { ok: true };
  }
  if (path === '/api/prompt-presets/delete') {
    state.promptPresets = state.promptPresets.filter((p) => p.id !== b.id);
    return { ok: true };
  }
  if (path === '/api/settings/notify') {
    state.notify = { ...state.notify, ...b };
    return { ok: true, message: b.test ? T('演示模式：已触发模拟提醒', 'Demo: test notification sent') : T('提醒设置已更新', 'Notification settings saved') };
  }
  if (path === '/api/settings/notion-write') {
    state.notionWrite = { ...state.notionWrite, ...b };
    return { ok: true, message: T('Notion 审批设置已更新', 'Notion approval settings saved') };
  }
  if (path === '/api/agents/batch-update') {
    for (const u of b.updates || []) {
      const target = state.agents.find((a) => a.id === u.id);
      if (target) {
        Object.assign(target, {
          cleanPrompt: u.cleanPrompt,
          baseUrl: u.baseUrl,
          models: typeof u.models === 'string' ? u.models.split(',').map((s) => s.trim()).filter(Boolean) : u.models,
          systemPrompt: u.systemPrompt,
        });
      }
    }
    return { ok: true, message: T('演示模式：通道设置已在内存中更新', 'Demo: channel settings updated for this page only') };
  }
  if (path === '/api/groups') {
    g = { id: crypto.randomUUID(), name: b.name || T(`新群聊 ${state.groups.length + 1}`, `New group ${state.groups.length + 1}`), messages: [], agentStates: {} };
    state.groups.unshift(g);
    state.activeGroupId = g.id;
    return { ok: true, group: g, agents: groupAgents(g), live: { running: false } };
  }
  if (path.endsWith('/delete')) {
    const idx = state.groups.indexOf(g);
    if (idx >= 0) state.groups.splice(idx, 1);
    if (!state.groups.length) {
      state.groups.push({ id: crypto.randomUUID(), name: T('新对话', 'New chat'), messages: [], agentStates: {} });
    }
    state.activeGroupId = state.groups[0].id;
    return { ok: true, group: state.groups[0] };
  }
  if (path.endsWith('/notion/undo')) {
    throw Error(T('演示模式不连接 Notion，不会修改远端页面', "The demo isn't connected to Notion and won't change any page."));
  }
  return response();
}
