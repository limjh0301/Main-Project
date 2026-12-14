// 작은 XML 트리 파서/직렬화기. HWPX 파트를 원형 그대로 다시 쓰는 것이 목적이다.
// 노드: {type:'el', name, attrs:[[k,v]...], children:[]} | {type:'text', value} | {type:'raw', value}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e];
  });
}
export const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

export function parseXml(src) {
  const root = { type: 'el', name: '#document', attrs: [], children: [] };
  const stack = [root];
  let i = 0;
  const top = () => stack[stack.length - 1];
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { pushText(src.slice(i)); break; }
    if (lt > i) pushText(src.slice(i, lt));
    if (src.startsWith('<?', lt)) {
      const e = src.indexOf('?>', lt); top().children.push({ type: 'raw', value: src.slice(lt, e + 2) }); i = e + 2;
    } else if (src.startsWith('<!--', lt)) {
      const e = src.indexOf('-->', lt); top().children.push({ type: 'raw', value: src.slice(lt, e + 3) }); i = e + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const e = src.indexOf(']]>', lt); top().children.push({ type: 'text', value: src.slice(lt + 9, e) }); i = e + 3;
    } else if (src.startsWith('<!', lt)) {
      const e = src.indexOf('>', lt); top().children.push({ type: 'raw', value: src.slice(lt, e + 1) }); i = e + 1;
    } else if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt);
      const name = src.slice(lt + 2, e).trim();
      const el = stack.pop();
      if (!el || el.name !== name) throw new Error(`XML 태그가 맞지 않습니다: </${name}>`);
      i = e + 1;
    } else {
      // 여는 태그: 속성 값 안의 '>'를 피해서 끝을 찾는다
      let j = lt + 1; let q = null;
      while (j < src.length) {
        const c = src[j];
        if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
        j++;
      }
      let body = src.slice(lt + 1, j);
      const selfClose = body.endsWith('/');
      if (selfClose) body = body.slice(0, -1);
      const m = /^([^\s/>]+)/.exec(body);
      const el = { type: 'el', name: m[1], attrs: [], children: [] };
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g; let a;
      re.lastIndex = m[1].length;
      while ((a = re.exec(body))) el.attrs.push([a[1], decodeEntities(a[3] !== undefined ? a[3] : a[4])]);
      top().children.push(el);
      if (!selfClose) stack.push(el);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error('XML이 닫히지 않았습니다.');
  return root;
  function pushText(t) { top().children.push({ type: 'text', value: decodeEntities(t) }); }
}

export function serialize(node) {
  if (node.type === 'text') return escText(node.value);
  if (node.type === 'raw') return node.value;
  if (node.name === '#document') return node.children.map(serialize).join('');
  const attrs = node.attrs.map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
  if (!node.children.length) return `<${node.name}${attrs}/>`;
  return `<${node.name}${attrs}>${node.children.map(serialize).join('')}</${node.name}>`;
}

export const el = (name, attrs = {}, children = []) => ({
  type: 'el', name, attrs: Object.entries(attrs).map(([k, v]) => [k, String(v)]), children,
});
export const text = (value) => ({ type: 'text', value });

export function attr(node, k) { const a = node.attrs.find((x) => x[0] === k); return a ? a[1] : null; }
export function setAttr(node, k, v) {
  const a = node.attrs.find((x) => x[0] === k);
  if (a) a[1] = String(v); else node.attrs.push([k, String(v)]);
}
export const kids = (node, name) => node.children.filter((c) => c.type === 'el' && (!name || c.name === name));
export const kid = (node, name) => node.children.find((c) => c.type === 'el' && c.name === name) || null;

export function* walk(node) {
  yield node;
  if (node.children) for (const c of node.children) yield* walk(c);
}
export function clone(node) { return JSON.parse(JSON.stringify(node)); }
