import React, { useEffect, useRef, useState } from 'react';
import { cliKey, channelStatus, launchLabel } from './channel-status.mjs';
import { modelIds, mergeModelEdits } from './model-catalog.mjs';
import { splitModels } from './model-groups.mjs';
import { api } from './core.mjs';
import { T } from './i18n.mjs';
import { secretFields } from './settings-secrets.mjs';
import { Any, Icon, Switch, Face, whoColor } from './ui';

type Page = 'channels' | 'notion' | 'notify';
const EDIT_KEYS = ['cleanPrompt', 'baseUrl', 'apiKey', 'models', 'systemPrompt'];
const ADD = '__add';

const toList = (x: Any) => String(x || '').split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
const normalize = (a: Any) => ({ ...a, apiKey: '', models: Array.isArray(a.models) ? a.models.join(', ') : String(a.models || '') });

export function SettingsDialog({ boot, load, notify, ask, onModelsUpdated, onClose }: Any) {
  const ref = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState<Page>('channels');
  const [config, setConfig] = useState<Any[]>(boot.state.agents.map(normalize));
  const [activeId, setActiveId] = useState<string>(boot.state.agents[0]?.id || '');
  const [token, setToken] = useState('');
  const [showOlder, setShowOlder] = useState(false);
  const [newModel, setNewModel] = useState('');
  const [perm, setPerm] = useState(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  const previous = useRef<Any[]>(boot.state.agents.map(normalize));
  const versions = useRef<Record<string, number>>({});
  const [refreshState, setRefreshState] = useState<Record<string, Any>>({});
  // 设置是置顶弹窗，主页面的提示条会被挡住，结果要在弹窗里自己显示
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [swapping, setSwapping] = useState(false); // 换接入是来回切换，连点两下会切回去

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // 服务端数据更新时，没改过的字段跟着更新，改过的保留草稿
  useEffect(() => {
    const before = previous.current;
    const incoming = boot.state.agents.map(normalize);
    previous.current = incoming;
    setConfig((draft) => incoming.map((next: Any) => {
      const old = before.find((a) => a.id === next.id);
      const edited = draft.find((a) => a.id === next.id);
      if (!old || !edited) return edited || next;
      return Object.fromEntries(Object.keys({ ...next, ...edited }).map((key) =>
        [key, key === 'models' ? mergeModelEdits(next.models, old.models, edited.models).join(', ') : JSON.stringify(edited[key]) === JSON.stringify(old[key]) ? next[key] : edited[key]]));
    }));
  }, [boot.state.agents]);

  const changes = config.flatMap((draft: Any) => {
    const before = previous.current.find((a) => a.id === draft.id);
    const changed = Object.fromEntries(EDIT_KEYS.filter((key) => (key !== 'apiKey' || secretFields(draft.apiKey).apiKey) && JSON.stringify(draft[key]) !== JSON.stringify(before?.[key])).map((key) => [key, draft[key]]));
    return Object.keys(changed).length ? [{ id: draft.id, ...changed, ...(Object.hasOwn(changed, 'models') ? { expectedModels: modelIds(before?.models) } : {}) }] : [];
  });
  const changeCount = changes.reduce((n, c) => n + Object.keys(c).filter((k) => EDIT_KEYS.includes(k)).length, 0);

  const run = async (fn: () => Promise<Any>) => {
    try {
      const r = await fn();
      if (r === undefined) return;
      if (r?.ok === false) throw Error(r.error || T('操作没完成', 'Action didn’t complete'));
      notify(r?.message || T('已保存', 'Saved'));
      setMsg({ text: r?.message || T('已保存', 'Saved') });
      await load();
      return r;
    } catch (e) {
      notify((e as Error).message);
      setMsg({ text: (e as Error).message, bad: true });
    }
  };

  const close = async () => {
    if (changeCount && !(await ask(T('关掉设置？', 'Close settings?'), T(`还有 ${changeCount} 处改动没保存，关掉就丢了。`, `You have ${changeCount} unsaved change${changeCount === 1 ? '' : 's'}. Closing will discard ${changeCount === 1 ? 'it' : 'them'}.`)))) return;
    ref.current?.close();
    onClose();
  };

  const refreshModels = async (agent: Any) => {
    const id = agent.id;
    const version = (versions.current[id] || 0) + 1;
    versions.current[id] = version;
    setRefreshState((s) => ({ ...s, [id]: { busy: true } }));
    try {
      const r = await api('/api/agents/refresh-models', { agentId: id, baseUrl: agent.baseUrl, ...secretFields(agent.apiKey) });
      if (r.ok === false || !Array.isArray(r.models) || !r.models.length) throw Error(r.error || T('没拿到模型列表', 'Couldn’t get the model list'));
      if (!r.persisted || !r.modelCatalog) throw Error(T('服务端还没保存模型目录，确认服务已更新；草稿保留。', 'The server didn’t save the model catalog. Make sure the server is up to date. Your draft is kept.'));
      const baseline = previous.current.find((a) => a.id === id)?.models || '';
      onModelsUpdated(r.modelCatalog);
      if (versions.current[id] !== version) return;
      setConfig((draft) => draft.map((a) => {
        if (a.id !== id) return a;
        if (a.baseUrl !== agent.baseUrl || a.apiKey !== agent.apiKey) return { ...a, refreshNotice: T('刷的是已保存的接口；地址或密钥草稿变了，保存后再刷一次。', 'Refreshed using the saved endpoint. The URL or key draft changed, so save and refresh again.') };
        const merged = mergeModelEdits(r.modelCatalog.models, baseline, toList(a.models));
        return { ...a, models: merged.join(', '), refreshNotice: T(`刚刷新：找到 ${r.models.length} 个，新增 ${r.addedCount || 0} 个，模型目录已自动保存。`, `Refreshed: found ${r.models.length}, ${r.addedCount || 0} new. Model catalog saved.`) };
      }));
      setRefreshState((s) => ({ ...s, [id]: { busy: false } }));
    } catch (e) {
      if (versions.current[id] === version) setRefreshState((s) => ({ ...s, [id]: { busy: false, error: (e as Error).message } }));
    }
  };

  const cur = config.find((a) => a.id === activeId);
  const edit = (key: string, value: Any) => setConfig((d) => d.map((x) => (x.id === activeId ? { ...x, [key]: value } : x)));
  const subs = config.filter((a) => a.type !== 'custom-api');
  const apis = config.filter((a) => a.type === 'custom-api');
  const cli = boot.cliStatuses || {};

  const row = (a: Any) => {
    const st = channelStatus(a, cli);
    return (
      <button key={a.id} type="button" className={`set-ch ${a.id === activeId ? 'on' : ''}`} style={{ '--who': whoColor(a) } as React.CSSProperties}
        onClick={() => { setActiveId(a.id); setShowOlder(false); setNewModel(''); }}>
        <Face agent={a} size={30} />
        <span className="set-ch-text"><b>{a.handle}</b><small>{a.providerLabel && a.altProvider ? T(`走${a.providerLabel} · `, `via ${a.providerLabel} · `) : ''}{a.defaultModel || toList(a.models)[0] || T('没有模型', 'No models')}</small></span>
        <span className={`set-st ${st.ok ? '' : 'warn'}`}>{st.text}</span>
      </button>
    );
  };

  const modelsPane = (a: Any) => {
    const list = toList(a.models);
    const { recent, older } = splitModels(list, [a.defaultModel]);
    const chip = (m: string) => (
      <span key={m} className={`set-chip ${m === a.defaultModel ? 'def' : ''}`}>
        {m}{m === a.defaultModel ? T(' · 默认', ' · default') : ''}
        {m !== a.defaultModel && (
          <button type="button" aria-label={T(`从列表里去掉 ${m}`, `Remove ${m} from list`)} title={T('从列表里去掉', 'Remove from list')} onClick={() => edit('models', list.filter((x) => x !== m).join(', '))}>
            <Icon name="close" size={10} />
          </button>
        )}
      </span>
    );
    const addModel = () => {
      const id = newModel.trim();
      if (!id) return;
      if (!list.includes(id)) edit('models', [...list, id].join(', '));
      setNewModel('');
    };
    const rs = refreshState[a.id] || {};
    return (
      <div className="set-field">
        <div className="row justify-between">
          <span className="set-label">{T('模型', 'Models')} <small>{T(`${list.length} 个`, `${list.length}`)}</small></span>
          <button type="button" className="btn btn-secondary btn-xs" disabled={rs.busy} onClick={() => refreshModels(a)}>
            <Icon name="refresh" size={12} />
            {rs.busy ? T('正在刷新…', 'Refreshing…') : a.type === 'custom-api' ? T('从接口拉取', 'Fetch from API') : T('从本机刷新', 'Refresh locally')}
          </button>
        </div>
        <div className="set-chips">
          {recent.map(chip)}
          {showOlder && older.map(chip)}
          {older.length > 0 && (
            <button type="button" className="set-chip more" onClick={() => setShowOlder(!showOlder)}>
              {showOlder ? T('收起旧型号', 'Hide older') : T(`另有 ${older.length} 个旧型号`, `${older.length} older model${older.length === 1 ? '' : 's'}`)}
            </button>
          )}
        </div>
        <div className="set-add-model">
          <input aria-label={T('加一个型号', 'Add a model')} placeholder={T('手动加一个型号 ID，回车加入', 'Type a model ID and press Enter')} value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addModel(); } }} />
          <button type="button" className="btn btn-ghost btn-xs" disabled={!newModel.trim()} onClick={addModel}>{T('加入', 'Add')}</button>
        </div>
        {(rs.error || a.refreshNotice) && <p className={`set-note ${rs.error ? 'err' : ''}`} role="status">{rs.error || a.refreshNotice}</p>}
      </div>
    );
  };

  const detail = (a: Any) => {
    const st = channelStatus(a, cli);
    const key = cliKey(a.type);
    const c = cli[key];
    return (
      <>
        <div className="row gap-3">
          <Face agent={a} size={40} />
          <div className="grow">
            <b className="set-title">{a.handle}</b>
            <div className={`set-st ${st.ok ? '' : 'warn'}`}>{a.type === 'custom-api' ? T(`API 通道${a.providerLabel && a.altProvider ? `（走${a.providerLabel}）` : ''}`, `API channel${a.providerLabel && a.altProvider ? ` (via ${a.providerLabel})` : ''}`) : T('本机订阅', 'Local subscription')}{T('，', ', ')}{st.text}</div>
          </div>
        </div>

        {a.type !== 'custom-api' && c?.bin && (
          <div className="set-field">
            <span className="set-label">{T('程序位置', 'Program path')}{c.version ? <small>{T('版本', 'Version')} {c.version}</small> : null}{launchLabel(c) ? <small>{launchLabel(c)}</small> : null}</span>
            <div className="row gap-2">
              <div className="set-path grow" title={c.bin}><span>{c.bin}</span></div>
              {key !== 'gemini' && (
                <button type="button" className="btn btn-secondary btn-xs" onClick={() => run(() => api('/api/cli-login', { cliType: key }))}>
                  {st.ok ? T('重新登录', 'Sign in again') : T('登录', 'Sign in')}
                </button>
              )}
            </div>
          </div>
        )}

        {a.type === 'custom-api' && (
          <>
            <label className="set-field">
              <span className="set-label">{T('接口地址', 'Base URL')}</span>
              <input value={a.baseUrl || ''} placeholder="https://api.example.com/v1" onChange={(e) => edit('baseUrl', e.target.value)} />
            </label>
            <label className="set-field">
              <span className="set-label">{T('密钥', 'API key')}</span>
              <input type="password" autoComplete="off" value={a.apiKey || ''} placeholder={a.apiKeySet ? T('已填，留空不改', 'Saved. Leave blank to keep') : 'sk-…'} onChange={(e) => edit('apiKey', e.target.value)} />
            </label>
            {a.altProvider && (
              <div className="set-field">
                <span className="set-label">{T('接入', 'Connection')}{a.providerLabel ? <small>{T(`现在走${a.providerLabel}`, `Now via ${a.providerLabel}`)}</small> : null}</span>
                <div className="row gap-2">
                  <p className="set-note grow">{T(<>另存了一套{a.altProvider.providerLabel ? `「${a.altProvider.providerLabel}」` : ''}的地址、密钥和模型，@名字和群里的会话不变。</>, <>A second set of URL, key and models{a.altProvider.providerLabel ? ` (${a.altProvider.providerLabel})` : ''} is saved. Switching keeps the @name and group sessions.</>)}</p>
                  <button type="button" className="btn btn-secondary btn-xs" disabled={swapping} onClick={async () => {
                    if (changes.some((c: Any) => c.id === a.id)) return setMsg({ text: T('这个通道还有改动没保存，先保存或撤销再换', 'This channel has unsaved changes. Save or undo them before switching.'), bad: true });
                    setSwapping(true);
                    try { await run(() => api('/api/agents/swap-provider', { id: a.id })); } finally { setSwapping(false); }
                  }}>{swapping ? T('正在换…', 'Switching…') : T(`换回${a.altProvider.providerLabel || '另一套'}`, a.altProvider.providerLabel ? `Switch to ${a.altProvider.providerLabel}` : 'Switch back')}</button>
                </div>
              </div>
            )}
          </>
        )}

        <div className="row gap-3">
          <div className="grow">
            <b>{T('只当群聊成员', 'Group member only')}</b>
            <p className="set-note">{T('不带 CLI 自带的编程助手提示词，只按群聊角色说话。', 'Skip the CLI’s built-in coding assistant prompt and speak only as a group chat member.')}</p>
          </div>
          <Switch ariaLabel={T('只当群聊成员', 'Group member only')} checked={a.cleanPrompt !== false} onChange={(v) => edit('cleanPrompt', v)} />
        </div>

        {modelsPane(a)}

        <label className="set-field">
          <span className="set-label">{T('角色提示词', 'Role prompt')} <small>{T('可不填', 'Optional')}</small></span>
          <textarea rows={4} placeholder={T('给这个 AI 定分工、语气或习惯…', 'Give this AI a role, tone or habits…')} value={a.systemPrompt || ''} onChange={(e) => edit('systemPrompt', e.target.value)} />
        </label>
      </>
    );
  };

  const addPane = (
    <>
      <b className="set-title">{T('加一个通道', 'Add a channel')}</b>
      <p className="set-note">{T('点一家就加进来，之后在左边点它填密钥。', 'Click a provider to add it, then select it on the left to enter a key.')}</p>
      <div className="set-presets">
        {(boot.vendorPresets || []).map((v: Any) => {
          const exists = boot.state.agents.some((a: Any) => a.handle.toLowerCase() === v.handle.toLowerCase());
          return (
            <button key={v.vendor} type="button" className="btn btn-secondary btn-sm" disabled={exists} title={exists ? T('已经加过了', 'Already added') : T(`加入 ${v.vendor}`, `Add ${v.vendor}`)}
              onClick={() => run(async () => {
                const r = await api('/api/agents', { handle: v.handle, name: v.name, color: v.color, baseUrl: v.baseUrl, apiKey: '', models: v.models });
                if (r?.agent?.id) setActiveId(r.agent.id);
                return { ...r, message: T(`已加入 ${v.handle}，在下面填密钥后点保存`, `Added ${v.handle}. Enter a key below and click Save.`) };
              })}>
              {v.vendor}{exists && <small>{T('已加', 'Added')}</small>}
            </button>
          );
        })}
      </div>
      <div className="set-row">
        <div className="grow">
          <b>{T('别的接口', 'Other API')}</b>
          <p className="set-note">{T('只要兼容 OpenAI 格式就能接，自己填地址和密钥。', 'Any OpenAI-compatible API works. Enter the URL and key yourself.')}</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => run(async () => {
          // 填错时不丢内容：带着原来填的和错误原因重新弹出，直到成功或取消
          let values = ['', 'https://', '', ''], problem = '';
          for (;;) {
            const v = await ask(T('加一个接口', 'Add an API'), problem, [
              { label: T('名字（比如 Groq）', 'Name (e.g. Groq)'), value: values[0] },
              { label: T('接口地址（比如 https://api.groq.com/openai/v1）', 'Base URL (e.g. https://api.groq.com/openai/v1)'), value: values[1] },
              { label: T('密钥', 'API key'), type: 'password', value: values[2] },
              { label: T('模型 ID，多个用逗号隔开', 'Model IDs, comma-separated'), value: values[3] },
            ]);
            if (!v) return undefined;
            values = v;
            const handle = v[0].trim().replace(/^@/, '');
            let baseUrl = v[1].trim();
            if (baseUrl && !/^https?:\/\//i.test(baseUrl)) baseUrl = 'https://' + baseUrl;
            baseUrl = baseUrl.replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '');
            problem = !handle ? T('名字没填。', 'Name is required.')
              : boot.state.agents.some((a: Any) => a.handle.toLowerCase() === handle.toLowerCase()) ? T(`已经有叫 ${handle} 的通道了，换个名字。`, `A channel named ${handle} already exists. Try another name.`)
              : !/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(baseUrl) ? T('接口地址不对，要写完整网址，比如 https://api.groq.com/openai/v1。', 'Invalid base URL. Use a full URL, e.g. https://api.groq.com/openai/v1.')
              : !v[3].split(/[,，\s]+/).some((x: string) => x.trim()) ? T('至少填一个模型 ID。', 'Enter at least one model ID.')
              : '';
            if (problem) continue;
            try {
              const r = await api('/api/agents', { handle, baseUrl, ...secretFields(v[2]), models: v[3].split(/[,，\s]+/).map((x: string) => x.trim()).filter(Boolean).join(', ') });
              if (r?.ok === false) throw Error(r.error || T('没加上', 'Couldn’t add it'));
              if (r?.agent?.id) setActiveId(r.agent.id);
              return { ...r, message: T(`已加入 ${handle}`, `Added ${handle}`) };
            } catch (e) {
              problem = T(`没加上：${(e as Error).message}`, `Couldn’t add it: ${(e as Error).message}`);
            }
          }
        })}>
          <Icon name="plus" size={12} />
          {T('自己填', 'Custom')}
        </button>
      </div>
    </>
  );

  const notionOn = !!boot.state.notionTokenSet;
  const n = boot.state.notify || {};

  return (
    <dialog ref={ref} className="settings-dialog" aria-label={T('设置', 'Settings')} onCancel={(e) => { e.preventDefault(); close(); }}>
      <nav className="set-nav">
        <h2>{T('设置', 'Settings')}</h2>
        {([['channels', T('通道', 'Channels'), config.length], ['notion', 'Notion'], ['notify', T('回复提醒', 'Notifications')]] as [Page, string, number?][]).map(([id, label, count]) => (
          <button key={id} type="button" className={page === id ? 'on' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
            {label}{count ? <small>{count}</small> : null}
          </button>
        ))}
        <span className="grow" />
        <button type="button" className="set-close" onClick={close}>
          <Icon name="close" size={14} />
          {T('关闭', 'Close')}
        </button>
      </nav>

      {page === 'channels' && (
        <>
          <div className="set-list">
            <h3>{T('订阅（本机登录）', 'Subscriptions (local sign-in)')}</h3>
            {subs.map(row)}
            <h3>API</h3>
            {apis.map(row)}
            <button type="button" className={`set-ch add ${activeId === ADD ? 'on' : ''}`} onClick={() => setActiveId(ADD)}>
              <Icon name="plus" size={14} />
              {T('加一个通道', 'Add a channel')}
            </button>
          </div>
          <div className="set-detail">
            <div className="set-detail-body">{activeId === ADD ? addPane : cur ? detail(cur) : null}</div>
            <div className="set-foot">
              <span className={`set-note ${msg?.bad ? 'danger-text' : ''}`} role="status">{changeCount ? T(`改了 ${changeCount} 处，还没保存`, `${changeCount} unsaved change${changeCount === 1 ? '' : 's'}`) : msg?.text || T('没有没保存的改动', 'No unsaved changes')}</span>
              <button type="button" className="btn btn-primary btn-sm" disabled={!changeCount}
                onClick={() => run(async () => {
                  const submitted = changes;
                  const r = await api('/api/agents/batch-update', { updates: submitted });
                  if (r.ok !== false) setConfig(draft => draft.map(a => {
                    const sent: Any = submitted.find(c => c.id === a.id);
                    return sent?.apiKey && a.apiKey === sent.apiKey ? { ...a, apiKey: '', apiKeySet: true } : a;
                  }));
                  return r;
                })}>
                {T('保存', 'Save')}
              </button>
            </div>
          </div>
        </>
      )}

      {page === 'notion' && (
        <div className="set-page">
          <b className="set-title">Notion</b>
          <div className="set-row first">
            <div className="grow">
              <b>{T('集成密钥', 'Integration token')}</b>
              <div className={`set-st ${notionOn ? '' : 'warn'}`}>{notionOn ? T('已填，API 通道能读授权给它的页面', 'Added. API channels can read pages shared with it') : T('还没填', 'Not added')}</div>
            </div>
            {notionOn && (
              <button type="button" className="btn btn-ghost btn-xs danger-text" onClick={() => run(async () => {
                if (await ask(T('清除 Notion 密钥？', 'Remove Notion token?'), T('清除后 API 通道就读不了 Notion 了。', 'API channels will no longer be able to read Notion.'))) return api('/api/settings/notion', { clear: true });
              })}>{T('清除', 'Remove')}</button>
            )}
          </div>
          <div className="row gap-2">
            <input className="grow" type="password" aria-label={T('Notion 密钥', 'Notion token')} autoComplete="off" placeholder={notionOn ? T('换一个密钥：粘贴新的 ntn_…', 'Replace token: paste a new ntn_…') : T('粘贴 ntn_… 或 secret_…', 'Paste ntn_… or secret_…')} value={token} onChange={(e) => setToken(e.target.value)} />
            <button type="button" className="btn btn-primary btn-sm" disabled={!secretFields(token, 'token').token} onClick={() => run(async () => {
              const r = await api('/api/settings/notion', secretFields(token, 'token'));
              setToken('');
              return r;
            })}>{T('保存并测试', 'Save and test')}</button>
          </div>
          <div className="set-row">
            <div className="grow">
              <b>{T('写 Notion 前先问我', 'Ask before writing to Notion')}</b>
              <p className="set-note">{T('每次写入或整页重写，先在群里出一张审批卡，一直等你点允许。', 'Each write or full-page rewrite posts an approval card in the group and waits until you allow it.')}</p>
            </div>
            <Switch ariaLabel={T('写 Notion 前先问我', 'Ask before writing to Notion')} checked={boot.state.notionWrite?.confirm !== false} onChange={(v) => run(() => api('/api/settings/notion-write', { confirm: v }))} />
          </div>
          <div className="set-row">
            <div className="grow">
              <b>{T('谁能写', 'Who can write')}</b>
              <p className="set-note">{T('只有 ChatGPT-API。其他 API 通道只读；订阅通道用各自应用里的 Notion 连接。', 'Only ChatGPT-API. Other API channels are read-only. Subscription channels use the Notion connection in their own apps.')}</p>
            </div>
          </div>
        </div>
      )}

      {page === 'notify' && (
        <div className="set-page">
          <b className="set-title">{T('回复提醒', 'Notifications')}</b>
          <div className="set-row first">
            <div className="grow">
              <b>{T('回复完成或出错时提醒我', 'Notify me when a reply finishes or fails')}</b>
              <p className="set-note">{T('5 分钟没动静、等你审批 Notion 时也会提醒。', 'Also when nothing happens for 5 minutes, or a Notion approval is waiting.')}</p>
            </div>
            <Switch ariaLabel={T('回复完成或出错时提醒我', 'Notify me when a reply finishes or fails')} checked={n.enabled !== false} onChange={(v) => run(() => api('/api/settings/notify', { enabled: v }))} />
          </div>
          <div className="set-row">
            <div className="grow"><b>{T('提示音', 'Sound')}</b></div>
            <Switch ariaLabel={T('提示音', 'Sound')} checked={n.sound !== false} onChange={(v) => run(() => api('/api/settings/notify', { sound: v }))} />
          </div>
          <div className="set-row">
            <div className="grow">
              <b>{T('浏览器通知', 'Browser notifications')}</b>
              <div className={`set-st ${perm === 'granted' ? '' : 'warn'}`}>
                {{ granted: T('已允许', 'Allowed'), denied: T('被拒绝了，要去浏览器设置里打开', 'Blocked. Turn it on in browser settings'), default: T('还没允许', 'Not allowed yet'), unsupported: T('这个浏览器不支持', 'Not supported in this browser') }[perm] || perm}
              </div>
            </div>
            {perm === 'default' && (
              <button type="button" className="btn btn-secondary btn-xs" onClick={() => Notification.requestPermission().then(setPerm)}>
                <Icon name="bell" size={12} />
                {T('去允许', 'Allow')}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => run(() => api('/api/settings/notify', { test: 'mac' }))}>{T('发一条试试', 'Send a test')}</button>
          </div>
        </div>
      )}
    </dialog>
  );
}
