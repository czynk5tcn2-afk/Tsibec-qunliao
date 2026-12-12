// 界面语言：只有在线演示站（npm run build:demo）跟随访客浏览器，非中文浏览器显示英文；
// ?lang=zh / ?lang=en 可以强制。本机版始终中文。
import { demoOnly } from './core.mjs';

export const LANG = (() => {
  if (!demoOnly) return 'zh';
  try {
    const q = new URLSearchParams(globalThis.location?.search || '').get('lang');
    if (q === 'zh' || q === 'en') return q;
    const langs = globalThis.navigator?.languages?.length ? globalThis.navigator.languages : [globalThis.navigator?.language || ''];
    return /^zh/i.test(langs[0] || '') ? 'zh' : 'en';
  } catch { return 'zh'; }
})();

export const isEn = LANG === 'en';
/** T('中文', 'English')：中文原样保留，英文访客看到第二个参数。 */
export const T = (zh, en) => (isEn ? en : zh);

if (isEn && globalThis.document) globalThis.document.documentElement.lang = 'en';
