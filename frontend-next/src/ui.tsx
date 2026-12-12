import React, { useState, useEffect, useRef, memo } from 'react';
import MarkdownIt from 'markdown-it';
import { renderAcknowledgedFiles } from './file-receipts.mjs';
import { T } from './i18n.mjs';

export type Any = any;

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });
const userMd = new MarkdownIt({ html: false, linkify: true, breaks: true });
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const info = tokens[idx].info ? tokens[idx].info.trim().split(/\s+/)[0] : '';
  return `<div class="code-wrap"><div class="code-bar"><span class="code-lang">${info || 'text'}</span><button class="copy-code" type="button">${T('复制代码', 'Copy code')}</button></div>${defaultFence(tokens, idx, options, env, self)}</div>`;
};

userMd.renderer.rules.fence = md.renderer.rules.fence;
export const Markdown = memo(({ text, preserveBreaks = false, writtenFiles = [] }: { text: string; preserveBreaks?: boolean; writtenFiles?: Any[] }) => (
  <div
    className="prose"
    onClick={(e) => {
      const btn = (e.target as HTMLElement).closest('.copy-code') as HTMLButtonElement | null;
      if (!btn) return;
      const code = btn.closest('.code-wrap')?.querySelector('code')?.textContent || '';
      navigator.clipboard
        .writeText(code)
        .then(() => {
          btn.textContent = T('已复制 ✓', 'Copied ✓');
          setTimeout(() => {
            btn.textContent = T('复制代码', 'Copy code');
          }, 1600);
        })
        .catch(() => {
          btn.textContent = T('复制失败', 'Copy failed');
        });
    }}
    dangerouslySetInnerHTML={{
      __html: (preserveBreaks ? userMd : md).render(
        renderAcknowledgedFiles(text, writtenFiles)
      ),
    }}
  />
));

export const money = (x: Any) => (typeof x === 'number' ? `$${x.toFixed(4)}` : T('未知', 'N/A'));

export function avatarUrl(handle?: string): string {
  const h = (handle || '').toLowerCase();
  if (h.includes('claude')) return '/avatars/claude.svg';
  if (h.includes('gemini')) return '/avatars/gemini.svg';
  if (h.includes('gpt') || h.includes('openai')) return '/avatars/openai.svg';
  if (h === 'glm') return '/avatars/zai.svg';
  if (h === 'mimo') return '/avatars/xiaomimimo.svg';
  return `/avatars/${h}.svg`;
}

export function whoColor(agent?: Any): string {
  if (!agent) return 'var(--text-secondary)';
  if (agent.baseAgentId) return agent.color || 'var(--accent)';
  const h = String(agent.handle || '').toLowerCase();
  if (h.includes('claude')) return 'var(--c-claude)';
  if (h.includes('gemini')) return 'var(--c-gemini)';
  if (h.includes('gpt') || h.includes('openai')) return 'var(--c-gpt)';
  if (h.includes('deepseek')) return 'var(--c-deepseek)';
  return agent.color || 'var(--accent)';
}

export type IconName =
  | 'sidebar'
  | 'chevronDown'
  | 'chevronUp'
  | 'chevronRight'
  | 'plus'
  | 'search'
  | 'layers'
  | 'file'
  | 'checkSquare'
  | 'settings'
  | 'sun'
  | 'moon'
  | 'send'
  | 'stop'
  | 'reply'
  | 'copy'
  | 'eye'
  | 'eyeOff'
  | 'refresh'
  | 'undo'
  | 'trash'
  | 'edit'
  | 'external'
  | 'sliders'
  | 'check'
  | 'close'
  | 'download'
  | 'zap'
  | 'tool'
  | 'bell'
  | 'key'
  | 'sparkle'
  | 'chat'
  | 'arrowUp'
  | 'arrowDown'
  | 'more'
  | 'clip'
  | 'pip';

export function Icon({ name, size = 15, className = '' }: { name: IconName; size?: number; className?: string }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: `ui-icon ${className}`,
    'aria-hidden': true,
  };
  switch (name) {
    case 'sidebar':
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <line x1="9" y1="4" x2="9" y2="20" />
        </svg>
      );
    case 'chevronDown':
      return (
        <svg {...props}>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      );
    case 'chevronUp':
      return (
        <svg {...props}>
          <polyline points="18 15 12 9 6 15" />
        </svg>
      );
    case 'chevronRight':
      return (
        <svg {...props}>
          <polyline points="9 18 15 12 9 6" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...props}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      );
    case 'search':
      return (
        <svg {...props}>
          <circle cx="11" cy="11" r="7.5" />
          <line x1="20" y1="20" x2="16.2" y2="16.2" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...props}>
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 17 12 22 22 17" />
          <polyline points="2 12 12 17 22 12" />
        </svg>
      );
    case 'file':
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
    case 'checkSquare':
      return (
        <svg {...props}>
          <polyline points="9 11 12 14 22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="4.5" />
          <line x1="12" y1="2" x2="12" y2="4" />
          <line x1="12" y1="20" x2="12" y2="22" />
          <line x1="4.93" y1="4.93" x2="6.34" y2="6.34" />
          <line x1="17.66" y1="17.66" x2="19.07" y2="19.07" />
          <line x1="2" y1="12" x2="4" y2="12" />
          <line x1="20" y1="12" x2="22" y2="12" />
          <line x1="4.93" y1="19.07" x2="6.34" y2="17.66" />
          <line x1="17.66" y1="6.34" x2="19.07" y2="4.93" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...props}>
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      );
    case 'send':
      return (
        <svg {...props}>
          <line x1="12" y1="19" x2="12" y2="5" />
          <polyline points="5 12 12 5 19 12" />
        </svg>
      );
    case 'stop':
      return (
        <svg {...props}>
          <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
        </svg>
      );
    case 'reply':
      return (
        <svg {...props}>
          <polyline points="9 17 4 12 9 7" />
          <path d="M20 18v-2a4 4 0 0 0-4-4H4" />
        </svg>
      );
    case 'copy':
      return (
        <svg {...props}>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      );
    case 'eye':
      return (
        <svg {...props}>
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case 'eyeOff':
      return (
        <svg {...props}>
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...props}>
          <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
    case 'undo':
      return (
        <svg {...props}>
          <path d="M3 7v6h6" />
          <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
        </svg>
      );
    case 'trash':
      return (
        <svg {...props}>
          <polyline points="3 6 5 6 21 6" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
        </svg>
      );
    case 'edit':
      return (
        <svg {...props}>
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
        </svg>
      );
    case 'external':
      return (
        <svg {...props}>
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          <polyline points="15 3 21 3 21 9" />
          <line x1="10" y1="14" x2="21" y2="3" />
        </svg>
      );
    case 'sliders':
      return (
        <svg {...props}>
          <line x1="4" y1="21" x2="4" y2="14" />
          <line x1="4" y1="10" x2="4" y2="3" />
          <line x1="12" y1="21" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12" y2="3" />
          <line x1="20" y1="21" x2="20" y2="16" />
          <line x1="20" y1="12" x2="20" y2="3" />
          <line x1="1" y1="14" x2="7" y2="14" />
          <line x1="9" y1="8" x2="15" y2="8" />
          <line x1="17" y1="16" x2="23" y2="16" />
        </svg>
      );
    case 'check':
      return (
        <svg {...props}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    case 'close':
      return (
        <svg {...props}>
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      );
    case 'download':
      return (
        <svg {...props}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
      );
    case 'zap':
      return (
        <svg {...props}>
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </svg>
      );
    case 'tool':
      return (
        <svg {...props}>
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
        </svg>
      );
    case 'bell':
      return (
        <svg {...props}>
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
      );
    case 'key':
      return (
        <svg {...props}>
          <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
        </svg>
      );
    case 'chat':
      return (
        <svg {...props}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'arrowUp':
      return (
        <svg {...props}>
          <line x1="12" y1="19" x2="12" y2="5" />
          <polyline points="6 11 12 5 18 11" />
        </svg>
      );
    case 'arrowDown':
      return (
        <svg {...props}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <polyline points="6 13 12 19 18 13" />
        </svg>
      );
    case 'more':
      return (
        <svg {...props}>
          <circle cx="5" cy="12" r="1.2" fill="currentColor" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" />
          <circle cx="19" cy="12" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'clip':
      return (
        <svg {...props}>
          <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
      );
    case 'pip':
      return (
        <svg {...props}>
          <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
          <rect x="12" y="12" width="6.5" height="5" rx="1" />
        </svg>
      );
    case 'sparkle':
    default:
      return (
        <svg {...props}>
          <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />
        </svg>
      );
  }
}

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <label className={`ui-switch-wrap ${disabled ? 'is-disabled' : ''}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel || (typeof label === 'string' ? label : undefined)}
        disabled={disabled}
        className={`ui-switch ${checked ? 'is-on' : ''}`}
        onClick={() => !disabled && onChange(!checked)}
      >
        <span className="ui-switch-thumb" />
      </button>
      {label && <span className="ui-switch-label">{label}</span>}
    </label>
  );
}

export function Segmented({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: {
  options: { value: string; label: React.ReactNode; disabled?: boolean; title?: string }[];
  value: string;
  onChange: (val: Any) => void;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div className={`ui-segmented ${className}`} role="group" aria-label={ariaLabel}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          disabled={opt.disabled}
          title={opt.title}
          className={value === opt.value ? 'selected' : ''}
          onClick={() => !opt.disabled && onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  sublabel?: string;
  color?: string;
  group?: string;
  /** 还不能用（没装、没登录、没填密钥）：灰掉，但仍可选 */
  muted?: boolean;
}

export function SelectMenu({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = T('请选择', 'Select'),
  searchable = false,
  allowCustom = false,
  searchPlaceholder = T('搜索…', 'Search…'),
  direction = 'down',
  align = 'left',
  prefix,
  className = '',
  title,
  foldGroup,
}: {
  value: string;
  options: SelectOption[];
  onChange: (val: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  searchable?: boolean;
  allowCustom?: boolean;
  searchPlaceholder?: string;
  direction?: 'down' | 'up';
  align?: 'left' | 'right';
  prefix?: React.ReactNode;
  className?: string;
  title?: string;
  /** 这一组默认收起，点「展开」或输入搜索时才显示 */
  foldGroup?: string;
}) {
  const [open, setOpen] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);

  const current = options.find((o) => o.value === value) || { value, label: value || placeholder };
  const folding = !!foldGroup && !q.trim() && !unfolded;
  const foldCount = foldGroup ? options.filter((o) => o.group === foldGroup).length : 0;
  const baseFiltered = options.filter(
    (o) => (!folding || o.group !== foldGroup) && (!q.trim() || o.label.toLowerCase().includes(q.toLowerCase()) || o.value.toLowerCase().includes(q.toLowerCase()))
  );
  const filtered: SelectOption[] =
    allowCustom && q.trim() && !baseFiltered.some((o) => o.value.toLowerCase() === q.trim().toLowerCase())
      ? [...baseFiltered, { value: q.trim(), label: q.trim(), sublabel: T('自定义', 'Custom') }]
      : baseFiltered;

  useEffect(() => {
    if (!open) {
      setQ('');
      setUnfolded(!!foldGroup && options.some((o) => o.group === foldGroup && o.value === value));
      return;
    }
    const idx = Math.max(
      0,
      filtered.findIndex((o) => o.value === value)
    );
    setActiveIdx(idx);
    const owner = wrapRef.current?.ownerDocument || document;
    const ownerWindow = owner.defaultView || window;
    const focusFrame = searchable
      ? ownerWindow.requestAnimationFrame(() => searchInputRef.current?.focus())
      : undefined;
    const onDocClick = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    owner.addEventListener('mousedown', onDocClick);
    return () => {
      owner.removeEventListener('mousedown', onDocClick);
      if (focusFrame !== undefined) ownerWindow.cancelAnimationFrame(focusFrame);
    };
  }, [open, searchable, value]);

  const activeValue = filtered[activeIdx]?.value;
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const option = list?.querySelector<HTMLElement>('.ui-select-option.focused');
    if (!list || !option) return;
    // Scroll only the options, not the surrounding chat or drawer.
    const bounds = list.getBoundingClientRect();
    const item = option.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [open, activeIdx, activeValue, q]);

  const groups = Array.from(new Set(filtered.map((o) => o.group || '')));
  const moveActive = (delta: number, target: EventTarget) => {
    if (!filtered.length) return;
    const next = (activeIdx + delta + filtered.length) % filtered.length;
    setActiveIdx(next);
    // Keep typing in search; move DOM focus only when navigating an option.
    if ((target as HTMLElement).closest('[role="option"]')) {
      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
      Array.from(buttons || []).find((button) => button.dataset.value === filtered[next].value)?.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActive(1, e.target);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(-1, e.target);
    } else if (e.key === 'Enter') {
      // A focused option's native button activation selects that option.
      if ((e.target as HTMLElement).closest('[role="option"]')) return;
      if (filtered[activeIdx]) {
        e.preventDefault();
        onChange(filtered[activeIdx].value);
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
  };

  return (
    <div
      ref={wrapRef}
      className={`ui-select-wrap ${className}`}
      onKeyDown={handleKeyDown}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title}
        className={`btn btn-secondary btn-sm ui-select-trigger ${open ? 'is-open' : ''}`}
        onClick={() => setOpen(!open)}
      >
        {prefix}
        {current.color && <span className="dot" style={{ background: current.color }} />}
        <span className="ui-select-text">{current.label || placeholder}</span>
        <Icon name={direction === 'up' ? 'chevronUp' : 'chevronDown'} size={13} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`ui-popover ui-select-menu dir-${direction} align-${align}`}
        >
          {searchable && (
            <div className="ui-select-search">
              <Icon name="search" size={13} />
              <input
                ref={searchInputRef}
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                value={q}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onChange={(e) => {
                  setQ(e.target.value);
                  setActiveIdx(0);
                }}
              />
            </div>
          )}
          <div ref={listRef} className="ui-select-list">
            {!filtered.length && <div className="ui-select-empty">{T('无匹配项', 'No matches')}</div>}
            {groups.map((grp) => (
              <div key={grp || '__default'} className="ui-select-group">
                {grp && <div className="ui-select-group-title">{grp}</div>}
                {filtered
                  .filter((o) => (o.group || '') === grp)
                  .map((o) => {
                    const active = o.value === value;
                    const focused = filtered[activeIdx]?.value === o.value;
                    return (
                      <button
                        key={o.value}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`ui-select-option ${active ? 'selected' : ''} ${focused ? 'focused' : ''} ${o.muted ? 'muted' : ''}`}
                        data-value={o.value}
                        onFocus={() => setActiveIdx(filtered.indexOf(o))}
                        onClick={() => {
                          onChange(o.value);
                          setOpen(false);
                          triggerRef.current?.focus();
                        }}
                      >
                        <span className="ui-select-option-main">
                          {o.color && <span className="dot" style={{ background: o.color }} />}
                          <span className="ui-select-option-label">{o.label}</span>
                        </span>
                        <span className="ui-select-option-side">
                          {o.sublabel && <small>{o.sublabel}</small>}
                          {active && <Icon name="check" size={13} />}
                        </span>
                      </button>
                    );
                  })}
              </div>
            ))}
            {folding && foldCount > 0 && (
              <button type="button" className="ui-select-fold" onMouseDown={(e) => e.preventDefault()} onClick={() => setUnfolded(true)}>
                <span>{T(`${foldGroup} · ${foldCount} 个`, `${foldGroup} · ${foldCount}`)}</span>
                <Icon name="chevronDown" size={13} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 成员头像：成员色圆底 + 白色品牌图标 */
export function Face({ agent, size = 30 }: { agent?: Any; size?: number }) {
  const [failed, setFailed] = useState(false);
  const handle = agent?.handle || '';
  return (
    <span className="face" style={{ '--who': whoColor(agent), width: size, height: size } as React.CSSProperties}>
      {failed || !handle ? (
        <span className="avatar avatar-letter">{(handle || '?').slice(0, 1)}</span>
      ) : (
        <img className="avatar" style={{ width: size * 0.55, height: size * 0.55 }} src={avatarUrl(handle)} alt="" onError={() => setFailed(true)} />
      )}
    </span>
  );
}

export function Dialog({ spec, close }: Any) {
  const ref = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<string[]>(spec.fields.map((f: Any) => String(f.value ?? '')));

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => previous?.focus();
  }, []);

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close(null);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          close(spec.fields.length ? values : true);
        }}
      >
        <div className="dialog-head">
          <h2>{spec.title}</h2>
          <button type="button" className="btn btn-ghost btn-sm icon-only" aria-label={T('关闭对话框', 'Close dialog')} onClick={() => close(null)}>
            <Icon name="close" size={15} />
          </button>
        </div>
        {spec.desc && <p className="dialog-desc">{spec.desc}</p>}
        {spec.fields.map((f: Any, i: number) => (
          <label key={i} className="field-label">
            <span>{f.label}</span>
            {f.options ? (
              <SelectMenu ariaLabel={f.label} value={values[i]} options={f.options}
                onChange={(value: string) => setValues(values.map((v: string, j: number) => i === j ? value : v))} />
            ) : f.multiline ? (
              <textarea
                autoFocus={i === 0}
                rows={4}
                value={values[i]}
                placeholder={f.placeholder || ''}
                onChange={(e) => setValues(values.map((v: string, j: number) => (i === j ? e.target.value : v)))}
              />
            ) : (
              <input
                autoFocus={i === 0}
                type={f.type || 'text'}
                value={values[i]}
                placeholder={f.placeholder || ''}
                onChange={(e) => setValues(values.map((v: string, j: number) => (i === j ? e.target.value : v)))}
              />
            )}
          </label>
        ))}
        <div className="row end gap-2 pt-1">
          <button type="button" className="btn btn-secondary" onClick={() => close(null)}>
            {T('取消', 'Cancel')}
          </button>
          <button className={`btn ${spec.danger ? 'btn-danger' : 'btn-primary'}`} type="submit">
            {spec.confirmText || T('确定', 'OK')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// Public CLI messages only, never private reasoning or tool payloads.
export function PublicProgress({ entries = [], label = T('过程说明', 'Progress notes') }: { entries?: Any[]; label?: string }) {
  if (!entries.length) return null;
  return <section className="public-progress" aria-label={label}><div className="public-progress-label">{label}</div>{entries.map((entry, i) => <div className="public-progress-entry" key={entry.id || i}><Markdown text={entry.text} preserveBreaks /></div>)}</section>;
}
export function LivePublicProgress({ live }: Any) {
  return <>{(live.publicProgress || []).map((p: Any) => <PublicProgress key={p.callId} entries={p.entries} label={`${p.handle} · ${p.interrupted ? T('未完成回复的过程说明', 'Progress notes from an unfinished reply') : T('正在回复 · 过程说明', 'Replying · Progress notes')}`} />)}</>;
}
