import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

export const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

export function loadModule(file, imports, globals = {}, extra = '') {
  const module = { exports: {} };
  const { code } = transformSync(source(file) + extra, { loader: 'jsx', format: 'cjs', jsx: 'automatic' });
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => {
    if (!(id in imports)) throw new Error(`Unexpected import: ${id}`);
    return imports[id];
  }, console, URL, URLSearchParams, AbortController, ...globals });
  return module.exports;
}
export const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

export function componentHarness() {
  const slots = [], effects = [];
  let cursor = 0;
  const react = {
    useMemo: calculate => calculate(),
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((dep, j) => dep !== slots[i].deps[j])) slots[i] = { fn, deps };
      return slots[i].fn;
    },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) {
        const state = { value: typeof initial === 'function' ? initial() : initial };
        state.set = next => { state.value = typeof next === 'function' ? next(state.value) : next; };
        slots[i] = state;
      }
      return [slots[i].value, slots[i].set];
    },
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(fn, deps) { const i = cursor++; const previous = slots[i]; if (!previous || deps.some((dep, j) => dep !== previous.deps[j])) { previous?.cleanup?.(); slots[i] = { deps }; effects.push(() => { slots[i].cleanup = fn(); }); } },
  };
  const jsx = (type, props) => ({ type, props });
  const render = (component) => { cursor = 0; const tree = component(); while (effects.length) effects.shift()(); return tree; };
  return { react, jsx, render };
}

export function find(node, match) {
  if (Array.isArray(node)) return node.map(n => find(n, match)).find(Boolean);
  if (node?.props) return match(node) ? node.props : find(node.props.children, match);
}
