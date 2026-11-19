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

export function supportedEfforts(agent, model) {
  if (agent?.type === 'custom-api') return apiEfforts(agent, model);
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
