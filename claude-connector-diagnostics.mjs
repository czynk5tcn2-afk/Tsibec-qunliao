import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Read only a bounded tail and surface fixed, non-sensitive messages, never CLI logs.
export function connectorWarningFromLog(log) {
  let warning = null;
  for (const line of String(log).split('\n')) {
    if (!line.includes('[claudeai-mcp]')) continue;
    if (/\[claudeai-mcp\] Fetched \d+ servers/.test(line)) warning = null;
    const match = line.match(/\[claudeai-mcp\] Fetch failed \(([A-Z0-9_]+)\) after \d+ attempt\(s\)/);
    if (!match) continue;
    const code = match[1];
    if (/^5\d\d$/.test(code)) warning = `Claude 的连接器目录服务返回 HTTP ${code}，重试后仍未加载。Notion 等连接器可能因此不可用；这不等于没有配置连接器，也不证明页面权限有问题。`;
    else if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_NETWORK'].includes(code)) warning = `Claude 的连接器目录加载遇到网络错误（${code}），重试后仍未完成。Notion 等连接器可能因此不可用；不能据此判定连接器未配置或要求重新登录。`;
    else if (['401', '403'].includes(code)) warning = `Claude 的连接器目录请求返回 HTTP ${code}。需要核查账号授权或服务访问状态，不能据此判定 Notion 页面权限有问题；程序没有修改登录信息。`;
    else if (code === '429') warning = 'Claude 的连接器目录请求受到限流（HTTP 429），重试后仍未加载。请稍后再尝试需要连接器的操作，无需反复重新配置。';
  }
  return warning;
}

export function beginConnectorDiagnostics() {
  let directory;
  try {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-ai-claude-mcp-'));
    fs.chmodSync(directory, 0o700);
    const file = path.join(directory, 'mcp.log');
    return {
      args: ['--debug=claudeai-mcp', '--debug-file', file],
      finish() {
        let fd;
        try {
          fd = fs.openSync(file, 'r');
          const size = fs.fstatSync(fd).size;
          const length = Math.min(size, 256 * 1024);
          const buffer = Buffer.alloc(length);
          const read = fs.readSync(fd, buffer, 0, length, Math.max(0, size - length));
          return connectorWarningFromLog(buffer.subarray(0, read).toString('utf8'));
        } catch { return null; }
        finally {
          if (fd !== undefined) try { fs.closeSync(fd); } catch {}
          try { fs.rmSync(directory, { recursive: true, force: true }); } catch {}
        }
      }
    };
  } catch {
    if (directory) try { fs.rmSync(directory, { recursive: true, force: true }); } catch {}
    return { args: [], finish: () => null };
  }
}
