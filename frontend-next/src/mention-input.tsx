import React, { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { mentionHandle, mentionTokens, atomicRange } from './mention-core.mjs';
import './mention-input.css';
import { T } from './i18n.mjs';
type Agent = { id: string; handle: string; color?: string };
export type MentionInputHandle = { focus(): void; insertMention(agentOrHandle: Agent | string): void };
type Props = { value: string; onChange(value: string): void; onSend(): void; onQueue?(): void; agents: Agent[]; placeholder?: string; ariaLabel: string; className?: string };
type Range = { start: number; end: number };
type Snapshot = Range & { text: string; separator?: number };
export const MentionInput = forwardRef<MentionInputHandle, Props>(function MentionInput(p, ref) {
  const root = useRef<HTMLDivElement>(null), text = useRef(p.value), composing = useRef(false);
  const saved = useRef<Range>({ start:p.value.length, end:p.value.length });
  const separator = useRef<number | undefined>(undefined), beforeComposition = useRef<Snapshot | null>(null);
  const undo = useRef<Snapshot[]>([]), redo = useRef<Snapshot[]>([]);
  const renderedAgents = useRef(''), mounted = useRef(false);
  const [query,setQuery] = useState<{start:number;end:number;term:string}|null>(null), [choice,setChoice] = useState(0);
  const id=useId();
  const pendingInput = useRef<Snapshot | null>(null);
  function selection(): Range {
    const el=root.current, s=el?.ownerDocument.getSelection();
    if(!el || !s?.rangeCount || !el.contains(s.anchorNode) || !el.contains(s.focusNode)) return saved.current;
    const r=s.getRangeAt(0), pre=el.ownerDocument.createRange();pre.selectNodeContents(el);pre.setEnd(r.startContainer,r.startOffset);
    const start=pre.toString().length;pre.setEnd(r.endContainer,r.endOffset);return saved.current={start,end:pre.toString().length};
  }
  function place(start:number,end=start) {
    const el=root.current;if(!el)return;
    const point=(pos:number):[Node,number]=>{let n=0;for(let i=0;i<el.childNodes.length;i++){const c=el.childNodes[i],len=c.textContent?.length||0;if(pos<=n+len)return c.nodeType===3?[c,Math.max(0,pos-n)]:[el,i+(pos>n?1:0)];n+=len;}return [el,el.childNodes.length];};
    const r=el.ownerDocument.createRange();r.setStart(...point(start));r.setEnd(...point(end));const s=el.ownerDocument.getSelection();s?.removeAllRanges();s?.addRange(r);saved.current={start,end};
  }
  function draw(value:string,range?:Range) {
    const el=root.current;if(!el)return;const d=el.ownerDocument,f=d.createDocumentFragment();let from=0;
    for(const t of mentionTokens(value,p.agents)){f.append(d.createTextNode(value.slice(from,t.start)));const span=d.createElement('span');span.contentEditable='false';span.className='mention-token';span.dataset.mention=String(t.start);span.textContent=value.slice(t.start,t.end);if(t.agent.color)span.style.color=t.agent.color;f.append(span);from=t.end;}
    f.append(d.createTextNode(value.slice(from)));if(value.endsWith('\n')){const br=d.createElement('br');br.dataset.caret='true';f.append(br);}el.replaceChildren(f);if(range)place(range.start,range.end);
  }
  function updateQuery(){if(composing.current)return;const s=selection(),m=text.current.slice(0,s.start).match(/(?:^|[^a-zA-Z0-9_@])@([^\s@]*)$/);if(s.start!==s.end||!m||mentionTokens(text.current,p.agents).some(t=>s.start>t.start&&s.start<=t.end)){setQuery(null);return;}setQuery({start:s.start-m[1].length-1,end:s.start,term:m[1]});setChoice(0);}
  const snapshot=():Snapshot=>({text:text.current,...selection(),separator:separator.current});
  function remember(s=snapshot()){undo.current.push(s);if(undo.current.length>200)undo.current.shift();redo.current=[];}
  function commit(value:string,start:number,end=start,record=true,sep?:number){if(record)remember();pendingInput.current=null;text.current=value;separator.current=sep;draw(value,{start,end});p.onChange(value);updateQuery();}
  function replace(value:string,r=selection(),autoSeparator=false){const {start,end}=atomicRange(text.current,p.agents,r.start,r.end);commit(text.current.slice(0,start)+value+text.current.slice(end),start+value.length,undefined,true,autoSeparator?start+value.length:undefined);}
  function insert(a:Agent|string){if(composing.current)return;const r=query?{start:query.start,end:query.end}:selection();root.current?.focus();const prefix=r.start&&!/\s/.test(text.current[r.start-1])?' ':'';replace(prefix+mentionHandle(a)+' ',r,true);setQuery(null);}
  function history(back:boolean){const src=back?undo:redo,dst=back?redo:undo,s=src.current.pop();if(!s)return;dst.current.push(snapshot());commit(s.text,s.start,s.end,false,s.separator);setQuery(null);}
  function remove(back:boolean){let {start,end}=selection();if(start===end){const t=mentionTokens(text.current,p.agents).find(t=>back?t.end===start||(separator.current===start&&t.end===start-1):t.start===start);if(t){start=t.start;end=Math.max(end,t.end);}else if(back)start=Math.max(0,start-([...text.current.slice(0,start)].pop()?.length||1));else end=Math.min(text.current.length,end+([...text.current.slice(end)][0]?.length||1));}replace('',{start,end});}
  useImperativeHandle(ref,()=>({focus:()=>root.current?.focus(),insertMention:insert}));
  const agentKey=JSON.stringify(p.agents.map(a=>[a.id,a.handle,a.color]));
  useLayoutEffect(()=>{if(composing.current)return;const changed=p.value!==text.current;if(changed){text.current=p.value;undo.current=[];redo.current=[];separator.current=undefined;saved.current={start:p.value.length,end:p.value.length};setQuery(null);}if(changed||!mounted.current||renderedAgents.current!==agentKey){const active=root.current?.ownerDocument.activeElement===root.current;draw(p.value,active?(changed?saved.current:selection()):undefined);mounted.current=true;renderedAgents.current=agentKey;}},[p.value,agentKey]);
  const options=query?p.agents.filter(a=>a.handle.replace(/^@/,'').toLowerCase().startsWith(query.term.toLowerCase())):[];
  return <div className="mention-input-wrap"><div ref={root} contentEditable suppressContentEditableWarning role="textbox" aria-label={p.ariaLabel} aria-multiline="true" aria-autocomplete="list" aria-controls={options.length?id:undefined} aria-activedescendant={options.length?`${id}-${choice}`:undefined} className={`mention-input ${p.className||''}`} data-placeholder={p.placeholder}
    onMouseUp={updateQuery} onKeyUp={e=>{if(!['ArrowDown','ArrowUp','Escape','Enter','Tab'].includes(e.key))updateQuery();}} onBlur={()=>setQuery(null)}
    onCompositionStart={()=>{beforeComposition.current=snapshot();composing.current=true;setQuery(null);}}
    onCompositionEnd={()=>{composing.current=false;const value=root.current?.textContent||'',s=selection();if(beforeComposition.current)remember(beforeComposition.current);beforeComposition.current=null;commit(value,s.start,s.end,false);}}
    onInput={()=>{if(!composing.current){const value=root.current?.textContent||'';if(value!==text.current){const s=selection();if(pendingInput.current)remember(pendingInput.current);commit(value,s.start,s.end,!pendingInput.current);pendingInput.current=null;}}}}
    onBeforeInput={e=>{const n=e.nativeEvent as InputEvent;if(composing.current||n.isComposing)return;pendingInput.current=snapshot();if(n.inputType==='insertText'&&n.data!==null){e.preventDefault();replace(n.data);}else if(n.inputType==='insertParagraph'||n.inputType==='insertLineBreak'){e.preventDefault();replace('\n');}else if(n.inputType==='deleteContentBackward'||n.inputType==='deleteContentForward'){e.preventDefault();remove(n.inputType==='deleteContentBackward');}else if(n.inputType==='historyUndo'||n.inputType==='historyRedo'){e.preventDefault();history(n.inputType==='historyUndo');}}}
    onPaste={e=>{e.preventDefault();replace(e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n'));}} onDrop={e=>e.preventDefault()}
    onCopy={e=>{const s=selection(),r=atomicRange(text.current,p.agents,s.start,s.end);if(r.start!==r.end){e.preventDefault();e.clipboardData.setData('text/plain',text.current.slice(r.start,r.end));}}}
    onCut={e=>{const s=selection(),r=atomicRange(text.current,p.agents,s.start,s.end);if(r.start!==r.end){e.preventDefault();e.clipboardData.setData('text/plain',text.current.slice(r.start,r.end));replace('',r);}}}
    onKeyDown={e=>{if(composing.current||e.nativeEvent.isComposing||e.keyCode===229)return;if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();history(!e.shiftKey);return;}if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='y'){e.preventDefault();history(false);return;}if(options.length&&['ArrowDown','ArrowUp','Enter','Tab'].includes(e.key)&&!e.shiftKey){e.preventDefault();if(e.key==='ArrowDown'||e.key==='ArrowUp')setChoice((choice+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);else insert(options[Math.min(choice,options.length-1)]);return;}if(e.key==='Escape'){e.preventDefault();setQuery(null);return;}if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&p.onQueue){e.preventDefault();setQuery(null);p.onQueue();return;}if(e.key==='Enter'){e.preventDefault();if(e.shiftKey)replace('\n');else{setQuery(null);p.onSend();}return;}if((e.key==='Backspace'||e.key==='Delete')&&!e.metaKey&&!e.ctrlKey&&!e.altKey){e.preventDefault();remove(e.key==='Backspace');}}}
  />{!!options.length&&<div id={id} role="listbox" className="mention-input-options">{options.map((a,i)=><button type="button" role="option" aria-selected={i===choice} id={`${id}-${i}`} key={a.id} className={i===choice?'selected':''} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(a)}>{mentionHandle(a)}</button>)}</div>}</div>;
});

// 输入框顶部的拖条：输入框贴在底部，所以往上拖变高、往下拖变矮；双击恢复默认。
// 拖出的高度是「最低高度」，字多了照样自动长高，到上限后出滚动条。
export function InputHeightGrip({ storageKey }: { storageKey: string }) {
  const key = 'input-height:' + storageKey;
  const grip = useRef<HTMLDivElement>(null);
  const apply = (h: number | null) => {
    const box = grip.current?.parentElement;
    if (!box) return;
    if (h) box.style.setProperty('--input-min', h + 'px');
    else box.style.removeProperty('--input-min');
  };
  useLayoutEffect(() => {
    let saved = 0;
    try { saved = Number(localStorage.getItem(key)) || 0; } catch {}
    if (saved) apply(saved);
  }, [key]);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const field = grip.current?.parentElement?.querySelector('.mention-input') as HTMLElement | null;
    if (!field || e.button !== 0) return;
    e.preventDefault();
    const win = field.ownerDocument.defaultView || window, body = field.ownerDocument.body;
    const startY = e.clientY, startH = field.getBoundingClientRect().height;
    const max = Math.round(win.innerHeight * 0.6);
    let last = startH;
    const move = (ev: PointerEvent) => { last = Math.round(Math.max(40, Math.min(max, startH + startY - ev.clientY))); apply(last); };
    const up = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', up);
      body.classList.remove('is-resizing-input');
      try { localStorage.setItem(key, String(last)); } catch {}
    };
    body.classList.add('is-resizing-input');
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', up);
  };
  const reset = () => { apply(null); try { localStorage.removeItem(key); } catch {} };
  return <div ref={grip} className="input-grip" role="separator" aria-orientation="horizontal" aria-label={T('拖动调整输入框高度', 'Drag to resize the input')} title={T('往上拖变高，往下拖变矮；双击恢复默认', 'Drag up to grow, down to shrink; double-click to reset')} onPointerDown={onPointerDown} onDoubleClick={reset} />;
}
