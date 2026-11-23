export const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// API 通道把档位原样发给接口，所以这里只列接口真收的档位，发了不收的会报 400。
// OpenAI 官方：GPT-6 系列 low～max（官方 latest-model 文档）；gpt-5.2 起和 gpt-5.1-codex-max 到 xhigh。
// 其他兼容接口（DeepSeek、Kimi 等）只按 low / medium / high。
function apiEfforts(agent, model = '') {
  const m = String(model || '');
  if (!/^(o1|o3|o4|gpt-5|gpt-6|deepseek-reasoner)/i.test(m)) return [];
  if (/^https:\/\/api\.openai\.com\//i.test(agent?.baseUrl || '')) {
    if (/^gpt-6/i.test(m)) return ['low', 'medium', 'high', 'xhigh', 'max'];
    if (/^gpt-5\.([2-9]|\d{2})|^gpt-5\.1-codex-max/i.test(m)) return ['low', 'medium', 'high', 'xhigh'];
  }
  return ['low', 'medium', 'high'];
}

// Claude CLI 的 --effort 不会列出各型号支持哪些档，按 Anthropic 官方「Thinking & Effort」表（2026-11 版）：
// 5 代及以后、Opus 4.7/4.8 到 max（含 xhigh）；4.6 没有 xhigh；Opus 4.5 只到 high；Sonnet/Haiku 4.5 及更早不支持档位。
function claudeEfforts(model = '') {
  const m = String(model || '').toLowerCase().match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/);
  if (!m) return ['low', 'medium', 'high', 'xhigh', 'max']; // 认不出的新命名按最新一代处理
  const [, family, major, minor = '0'] = m;
  const v = Number(major) + Number(minor) / 10;
  if (v >= 4.7) return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (v >= 4.6) return ['low', 'medium', 'high', 'max'];
  if (v >= 4.5 && family === 'opus') return ['low', 'medium', 'high'];
  return [];
}

export function supportedEfforts(agent, model) {
  if (agent?.type === 'custom-api') return apiEfforts(agent, model);
  if (agent?.type === 'cli-claude' && !agent?.modelEfforts?.[model]) return claudeEfforts(model);
  const levels = agent?.modelEfforts?.[model] || agent?.efforts || effortLevels;
  return effortLevels.filter(level => levels.includes(level));
}

export function effectiveEffort(agent, model, wanted = 'high') {
  const levels = supportedEfforts(agent, model);
  if (!levels.length) return null;
  if (levels.includes(wanted)) return wanted;
  const index = effortLevels.indexOf(wanted);
  return [...levels].reverse().find(level => effortLevels.indexOf(level) <= (index < 0 ? 2 : index)) || levels[0];
}
