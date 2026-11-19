import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(new URL('../src/ui.tsx', import.meta.url));
const source = readFileSync(new URL('../src/ui.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;

// Small hook/DOM adapter: exercise the actual component handlers and effects,
// without introducing a renderer dependency. Browser acceptance remains separate.
function menu({ searchable = false, value = 'a' } = {}) {
  const slots = [], effects = [], frames = new Map(), changes = [];
  let cursor = 0, tree, nodes = [], frameId = 0;
  const doc = { activeElement: null, addEventListener() {}, removeEventListener() {},
    defaultView: { requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; }, cancelAnimationFrame(id) { frames.delete(id); } },
  };
  const react = {
    memo: (x) => x,
    useState(initial) {
      const id = cursor++;
      if (!(id in slots)) slots[id] = initial;
      return [slots[id], (next) => { slots[id] = typeof next === 'function' ? next(slots[id]) : next; }];
    },
    useRef(initial) {
      const id = cursor++;
      return slots[id] ||= { current: initial };
    },
    useEffect(fn, deps) {
      const id = cursor++, old = slots[id];
      if (!old || deps.some((d, i) => !Object.is(d, old.deps[i]))) {
        effects.push(() => { old?.cleanup?.(); slots[id] = { deps, cleanup: fn() }; });
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const exports = {};
  new Function('require', 'exports', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', compiled)(
    (name) => name === 'react' ? react : name === 'react/jsx-runtime' ? { jsx, jsxs: jsx } : require(name),
    exports, doc, (fn) => { frames.set(++frameId, fn); return frameId; }, (id) => frames.delete(id),
  );
  function mount(node, parent = null) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((n) => mount(n, parent)); return; }
    if (!node.props) return;
    const dom = {
      node, parent, ownerDocument: doc, dataset: { value: node.props['data-value'] }, scrollTop: 0,
      closest() { return node.props.role === 'option' ? this : null; },
      contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; },
      focus() { doc.activeElement = this; node.props.onFocus?.(); },
      getBoundingClientRect() { return this.rect || { top: 0, bottom: 250 }; },
      querySelectorAll() { return nodes.filter((n) => n.node.props.role === 'option' && this.contains(n)); },
      querySelector() { return this.querySelectorAll().find((n) => n.node.props.className.includes('focused')); },
    };
    nodes.push(dom);
    if (node.props.ref) node.props.ref.current = dom;
    mount(node.props.children, dom);
  }
  function render(beforeEffects) {
    cursor = 0; nodes = [];
    tree = exports.SelectMenu({ value, searchable, options: ['a', 'b', 'c'].map((v) => ({ value: v, label: v })), onChange: (v) => changes.push(v) });
    mount(tree);
    beforeEffects?.();
    effects.splice(0).forEach((fn) => fn());
    return tree;
  }
  const find = (predicate) => nodes.find((n) => predicate(n.node.props, n.node.type));
  const option = (v) => find((p) => p.role === 'option' && p['data-value'] === v);
  const trigger = () => find((p) => p['aria-haspopup'] === 'listbox');
  function key(key, target = trigger(), nativeEvent = {}) {
    const e = { key, target, nativeEvent, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {} };
    tree.props.onKeyDown(e);
    // Native button activation follows an unprevented Enter.
    if (key === 'Enter' && !e.prevented && !nativeEvent.isComposing && nativeEvent.keyCode !== 229) target.node.props.onClick?.();
    return e;
  }
  render();
  function open() { trigger().node.props.onClick(); render(); render(); }
  return { render, open, key, option, trigger, find, changes, doc, frames, root: () => nodes[0] };
}

test('Tab-focused option Enter selects that option rather than the former highlight', () => {
  const m = menu(); m.open();
  m.option('c').focus(); m.render();
  m.key('Enter', m.option('c'));
  assert.deepEqual(m.changes, ['c']);
});

test('arrows move focused options and keep the new option highlighted', () => {
  const m = menu(); m.open(); m.option('b').focus(); m.render();
  m.key('ArrowDown', m.option('b'));
  assert.equal(m.doc.activeElement.dataset.value, 'c');
  m.render(); assert.match(m.option('c').node.props.className, /focused/);
  m.key('Enter', m.option('c')); assert.deepEqual(m.changes, ['c']);
});

test('search arrows retain input focus and Enter selects the highlighted result', () => {
  const m = menu({ searchable: true }); m.open();
  const input = m.find((p, t) => t === 'input'); input.focus();
  m.key('ArrowDown', input);
  assert.equal(m.doc.activeElement, input);
  m.render(); m.key('Enter', m.find((p, t) => t === 'input'));
  assert.deepEqual(m.changes, ['b']);
});

test('IME composition and Safari keyCode 229 do not select or move options', () => {
  const m = menu({ searchable: true }); m.open();
  const input = m.find((p, t) => t === 'input');
  input.node.props.onCompositionStart();
  m.key('Enter', input); m.key('ArrowDown', input);
  input.node.props.onCompositionEnd();
  m.key('Enter', input, { isComposing: true });
  m.key('Enter', input, { keyCode: 229 });
  assert.deepEqual(m.changes, []);
  m.render(); assert.match(m.option('a').node.props.className, /focused/);
});

test('focus leaving the component closes it; internal Tab does not', () => {
  const m = menu(); m.open();
  m.root().node.props.onBlur({ currentTarget: m.root(), relatedTarget: m.option('b') });
  m.render(); assert.ok(m.option('b'));
  m.root().node.props.onBlur({ currentTarget: m.root(), relatedTarget: null });
  m.render(); assert.equal(m.option('b'), undefined);
});

test('active option scrolls inside the list in both directions', () => {
  const m = menu(); m.open();
  m.key('ArrowDown');
  m.render(() => {
    const list = m.find((p) => p.className === 'ui-select-list');
    m.option('b').rect = { top: 260, bottom: 290 };
    list.scrollTop = 10;
  });
  assert.equal(m.find((p) => p.className === 'ui-select-list').scrollTop, 50);
  m.key('ArrowUp');
  m.render(() => {
    const list = m.find((p) => p.className === 'ui-select-list');
    m.option('a').rect = { top: -30, bottom: 0 };
    list.scrollTop = 80;
  });
  assert.equal(m.find((p) => p.className === 'ui-select-list').scrollTop, 50);
});
