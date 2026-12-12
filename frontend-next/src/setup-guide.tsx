// 接入 AI 的引导：空群里一个通道都不能用时显示整张卡；输入框里选了没接好的通道时弹出那一家的步骤。
import React, { useEffect, useRef, useState } from 'react';
import { api } from './core.mjs';
import { channelStatus, launchLabel, setupRows, setupSteps, NOT_INSTALLED } from './channel-status.mjs';
import { T } from './i18n.mjs';
import { Any, Face, Icon } from './ui';

// 剪贴板接口被拒时退回老办法（选中隐藏文本框再复制），都不行就提示手动选中
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

function Cmd({ text }: { text: string }) {
  const [label, setLabel] = useState(T('复制', 'Copy'));
  return (
    <div className="setup-cmd">
      <code>{text}</code>
      <button type="button" className="btn btn-secondary btn-xs" onClick={async () => {
        setLabel((await copyText(text)) ? T('已复制', 'Copied') : T('复制失败，请手动选中', 'Copy failed, select it manually'));
        setTimeout(() => setLabel(T('复制', 'Copy')), 1800);
      }}>
        {label}
      </button>
    </div>
  );
}

function Row({ row, cli, onOpenSettings, onLogin }: Any) {
  const a = row.agent;
  const steps = a ? setupSteps(a, cli) : null;
  return (
    <div className={`setup-row ${row.ok ? 'ok' : ''}`}>
      {a ? <Face agent={a} size={36} /> : <span className="face setup-api-face">API</span>}
      <div className="setup-row-main">
        <div className="setup-row-head">
          <b>{a ? a.handle : T('API 通道', 'API channels')}</b>
          <small>{a ? [cli?.[setupKey(a)]?.source || subtitle(a), launchLabel(cli?.[setupKey(a)])].filter(Boolean).join(' · ') : (row.names.length > 3 ? T(`${row.names.slice(0, 3).join('、')} 等 ${row.names.length} 家`, `${row.names.slice(0, 3).join(', ')} and ${row.names.length - 3} more`) : row.names.join(T('、', ', ')))}</small>
          <span className={`setup-st ${row.ok ? 'ok' : row.text === NOT_INSTALLED ? 'bad' : 'warn'}`}>{row.ok ? T('能用了', 'Ready') : row.text}</span>
        </div>
        {!row.ok && steps && (
          <>
            <p className="setup-note">{steps.note}</p>
            {steps.cmds.length > 0 && <Cmd text={steps.cmds.join(steps.sep || ' && ')} />}
            {steps.canLogin && (
              <button type="button" className="btn btn-secondary btn-xs setup-login" onClick={() => onLogin(setupKey(a))}>{T('在终端里打开登录', 'Sign in via terminal')}</button>
            )}
          </>
        )}
        {!row.ok && row.api && (
          <p className="setup-note">
            {T('有哪家的 API 密钥就填哪家，不填也不影响上面的订阅通道。', 'Add a key for any provider you have. Subscription channels above work without one.')}{' '}
            <button type="button" className="link-btn" onClick={onOpenSettings}>{T('去填密钥', 'Add key')}</button>
          </p>
        )}
      </div>
    </div>
  );
}

const setupKey = (a: Any) => (a.type === 'cli-codex' ? 'codex' : a.type === 'cli-claude' ? 'claude' : 'gemini');
const subtitle = (a: Any) => (a.type === 'cli-codex' ? T('Codex 命令行', 'Codex CLI') : a.type === 'cli-claude' ? 'Claude Code' : T('Gemini.app 或 Gemini 命令行', 'Gemini.app or Gemini CLI'));

// 重新检查：让服务立刻再找一遍本机工具，结果写回启动数据。
export function useRecheck(setBoot: Any) {
  const [state, setState] = useState<{ busy?: boolean; note?: string }>({});
  const recheck = async () => {
    setState({ busy: true });
    try {
      const r = await api('/api/env-check', {});
      setBoot((b: Any) => (b ? { ...b, cliStatuses: r.cliStatuses } : b));
      setState({ note: T('刚检查过', 'Just checked') });
    } catch (e) {
      setState({ note: (e as Error).message });
    }
  };
  return { ...state, recheck };
}

export function SetupGuide({ agents, cli, onlyId, onOpenSettings, recheck }: Any) {
  const [loginNote, setLoginNote] = useState('');
  const rows = setupRows(agents, cli).filter((r: Any) => !onlyId || r.id === onlyId);
  const rootRef = useRef<HTMLDivElement>(null);
  // 聊天区默认停在最底部；整张接入卡出现时先从标题看起
  useEffect(() => { if (!onlyId) rootRef.current?.parentElement?.scrollIntoView({ block: 'start' }); }, [onlyId]);
  const login = async (cliType: string) => {
    try {
      const r = await api('/api/cli-login', { cliType });
      setLoginNote(r.message || T('已打开终端，登录完回来点「重新检查」。', 'Terminal opened. Sign in, then come back and click Check again.'));
    } catch (e) {
      setLoginNote((e as Error).message);
    }
  };
  return (
    <div className="setup-guide" ref={rootRef}>
      <div className="setup-list">
        {rows.map((row: Any) => <Row key={row.id} row={row} cli={cli} onOpenSettings={onOpenSettings} onLogin={login} />)}
      </div>
      <div className="setup-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={recheck.busy} onClick={recheck.recheck}>
          <Icon name="refresh" size={13} />
          {recheck.busy ? T('正在检查…', 'Checking…') : T('重新检查', 'Check again')}
        </button>
        {!onlyId && <a className="btn btn-secondary btn-sm" href="/?demo" target="_blank" rel="noreferrer">{T('先看演示', 'View demo')}</a>}
        <span className="setup-foot" role="status">{loginNote || recheck.note || (onlyId ? '' : T('接好一个后这张卡就不再出现，之后在设置的「通道」页看状态', 'This card goes away once one is connected. Check status later under Settings > Channels.'))}</span>
      </div>
    </div>
  );
}

// 选了没接好的通道时弹出的小窗：只讲这一家怎么接，接好了自动关。
export function SetupDialog({ agent, agents, cli, recheck, onOpenSettings, onClose }: Any) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => previous?.focus();
  }, []);
  const api = agent.type === 'custom-api';
  const baseId = agent.baseAgentId || agent.id;
  const ready = api ? channelStatus(agent, cli).ok : setupRows(agents, cli).find((r: Any) => r.id === baseId)?.ok;
  useEffect(() => { if (ready) onClose(); }, [ready, onClose]);
  return (
    <dialog ref={ref} className="setup-dialog" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <div className="dialog-head">
        <h2>{T(<>接上 {agent.handle}</>, <>Connect {agent.handle}</>)}</h2>
        <button type="button" className="btn btn-ghost btn-sm icon-only" aria-label={T('关闭对话框', 'Close dialog')} onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <p className="dialog-desc">{T('这个通道现在还不能用，接好之前发给它的消息会报错。', 'This channel isn’t ready yet. Messages sent to it will fail until it’s connected.')}</p>
      {api ? (
        <div className="setup-actions">
          <span className="setup-foot">{T(<>在设置里填上 {agent.handle} 的 API 密钥就能用。</>, <>Add the {agent.handle} API key in settings to use it.</>)}</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => { onClose(); onOpenSettings(); }}>{T('去填密钥', 'Add key')}</button>
        </div>
      ) : (
        <SetupGuide agents={agents} cli={cli} onlyId={baseId} recheck={recheck} onOpenSettings={() => { onClose(); onOpenSettings(); }} />
      )}
    </dialog>
  );
}
