import { T } from './i18n.mjs';

export function renderAcknowledgedFiles(text, writtenFiles = []) {
  const written = new Set((writtenFiles || []).map(file => file.name));
  return String(text || '').replace(/<file\s+path=["']([^"']+)["']\s*>[\s\S]*?<\/file>/gi, (block, path) => {
    const name = path.trim().split('/').pop();
    return written.has(name) ? T(`\n> 已写入群共享文档《${name}》\n`, `\n> Saved to shared group doc “${name}”\n`) : block;
  });
}
