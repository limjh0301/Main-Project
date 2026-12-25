// 규정 문단 → 구조(제목, 연혁, 장·절, 조·항·호·목, 부칙, 별표)
import { norm, stripTags, isDeletedText, HISTORY_RE } from './tags.js';

export const LEVELS = ['jo', 'hang', 'ho', 'mok', 'se'];

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱㊲㊳㊴㊵㊶㊷㊸㊹㊺㊻㊼㊽㊾㊿';
const GANADA = '가나다라마바사아자차카타파하';

const RE = {
  heading: /^제\s*(\d+)\s*(편|장|절|관)(?:\s*의\s*(\d+))?(?:\s+(.*))?$/,
  jo: /^제\s*(\d+)\s*조(?:\s*의\s*(\d+))?\s*(?:\(([^()]*(?:\([^()]*\)[^()]*)*)\))?\s*(.*)$/s,
  hang: new RegExp(`^([${CIRCLED}])\\s*(.*)$`, 's'),
  ho: /^(\d{1,3})(?:\s*의\s*(\d+))?\.(?!\d)\s*(.*)$/s,
  mok: new RegExp(`^([${GANADA}])(?:\\s*의\\s*(\\d+))?\\.\\s*(.*)$`, 's'),
  se: /^(\d+)\)\s*(.*)$/s,
  addenda: /^[[<(【]?\s*부\s*칙\s*[\]>)】]?/,
  appendix: /^[[<(【]\s*(별\s*표|별\s*지|별\s*첨|서\s*식|붙\s*임)/,
};

/**
 * paras: [{text}] (문서 순서)
 * 반환: {title, titleIdx, history:[{idx,text}], headings:[], articles:[node], addenda:[{idx..}], appendices:[], all:[node], duplicates:[번호가 겹친 node]}
 * node: {level, key, label, title, text(태그 포함 원문), paras:[문단 번호], children, parent, deleted}
 */
export function parseRule(paras) {
  const rule = { title: '', titleIdx: -1, history: [], headings: [], articles: [], addenda: [], appendices: [], preamble: [], all: [], duplicates: [] };
  let zone = 'front'; // front → body → addenda/appendix
  let cur = { jo: null, hang: null, ho: null, mok: null, se: null };
  let last = null;
  let block = null;

  paras.forEach((p, idx) => {
    const raw = p.text.replace(/\r/g, '');
    const t = raw.trim();
    if (p.hasTable && !t) {
      if (block) { block.paras.push(idx); block.lines.push(''); }
      else if (last) last.tables = [...(last.tables || []), idx];
      return;
    }
    if (!t) return;

    if (RE.appendix.test(t)) { zone = 'appendix'; block = { kind: 'appendix', title: t, paras: [idx], lines: [t] }; rule.appendices.push(block); last = null; return; }
    if (RE.addenda.test(t) && /^[[<(【]?\s*부\s*칙\s*[\]>)】]?\s*(<.*>|\(.*\))?\s*$/.test(t)) {
      zone = 'addenda'; block = { kind: 'addenda', title: t, paras: [idx], lines: [t] }; rule.addenda.push(block); last = null; return;
    }
    if (zone === 'addenda' || zone === 'appendix') { block.paras.push(idx); block.lines.push(t); return; }

    if (zone === 'front') {
      if (HISTORY_RE.test(t)) { rule.history.push({ idx, text: t }); return; }
      if (!rule.title && !RE.jo.test(t) && !RE.heading.test(t)) { rule.title = norm(t); rule.titleIdx = idx; return; }
    }

    let m;
    if ((m = RE.heading.exec(t))) {
      zone = 'body';
      rule.headings.push({ idx, kind: m[2], key: m[1] + (m[3] ? `-${m[3]}` : ''), text: t });
      cur = { jo: null, hang: null, ho: null, mok: null, se: null };
      last = null;
      return;
    }
    if ((m = RE.jo.exec(t)) && (m[3] !== undefined || /^(삭\s*제|<|\[|$)/.test((m[4] || '').trim()))) {
      zone = 'body';
      const node = mk('jo', m[1] + (m[2] ? `-${m[2]}` : ''), `제${m[1]}조${m[2] ? `의${m[2]}` : ''}`, idx);
      node.title = m[3] !== undefined ? m[3].trim() : null;
      let rest = m[4] || '';
      rule.articles.push(node);
      cur = { jo: node, hang: null, ho: null, mok: null, se: null };
      last = node;
      const h = RE.hang.exec(rest.trim());
      if (h) { node.text = ''; addHang(h, idx); } else node.text = rest;
      return;
    }
    if (!cur.jo) {
      if (zone === 'front') rule.preamble.push({ idx, text: t });
      else rule.preamble.push({ idx, text: t });
      return;
    }
    if ((m = RE.hang.exec(t))) { addHang(m, idx); return; }
    if ((m = RE.ho.exec(t))) {
      const node = mk('ho', m[1] + (m[2] ? `-${m[2]}` : ''), `${m[1]}${m[2] ? `의${m[2]}` : ''}.`, idx);
      node.text = m[3];
      attach(node, cur.hang || cur.jo);
      cur.ho = node; cur.mok = null; cur.se = null; last = node;
      return;
    }
    if ((m = RE.mok.exec(t)) && (cur.ho || cur.hang)) {
      const node = mk('mok', m[1] + (m[2] ? `-${m[2]}` : ''), `${m[1]}${m[2] ? `의${m[2]}` : ''}.`, idx);
      node.text = m[3];
      attach(node, cur.ho || cur.hang);
      cur.mok = node; cur.se = null; last = node;
      return;
    }
    if ((m = RE.se.exec(t)) && (cur.mok || cur.ho)) {
      const node = mk('se', m[1], `${m[1]})`, idx);
      node.text = m[2];
      attach(node, cur.mok || cur.ho);
      cur.se = node; last = node;
      return;
    }
    // 이어지는 문단
    if (last) { last.text += `\n${t}`; last.paras.push(idx); }
  });

  // 같은 부모 아래 번호가 겹치면 두 번째부터 "2#2"처럼 구별한다(맞댈 때 앞 항목을 잃지 않도록)
  (function distinguish(list) {
    const seen = new Map();
    for (const n of list) {
      const c = (seen.get(n.key) || 0) + 1;
      seen.set(n.key, c);
      if (c > 1) { n.key = `${n.key}#${c}`; rule.duplicates.push(n); }
      distinguish(n.children);
    }
  })(rule.articles);

  for (const n of rule.all) n.deleted = isDeletedText(ownText(n)) || (!ownText(n).trim() && !n.children.length && !n.tables);
  return rule;

  function addHang(m, idx) {
    const num = CIRCLED.indexOf(m[1]) + 1;
    const node = mk('hang', String(num), m[1], idx);
    node.text = m[2];
    attach(node, cur.jo);
    cur.hang = node; cur.ho = null; cur.mok = null; cur.se = null; last = node;
  }
  function mk(level, key, label, idx) {
    const n = { level, key, label, title: null, text: '', paras: [idx], children: [], parent: null };
    rule.all.push(n);
    return n;
  }
  function attach(node, parent) { node.parent = parent; parent.children.push(node); }
}

/** 노드 자신의 글(번호·제목 제외, 태그 포함) */
export const ownText = (n) => n.text || '';
/** 비교용 정규화 글 */
export const cmpText = (n) => norm(ownText(n));

/** 사람이 읽는 위치: 제3조제1항제2호가목 */
export function location(n) {
  const chain = [];
  for (let x = n; x; x = x.parent) chain.unshift(x);
  return chain.map((x) => {
    if (x.level === 'jo') return x.label;
    if (x.level === 'hang') {
      // 항이 하나뿐인 조(항 번호 없는 조)는 항을 쓰지 않는다
      return `제${x.key.split('#')[0]}항`;
    }
    const [k, sub] = x.key.split('#')[0].split('-');
    if (x.level === 'ho') return `제${k}호${sub ? `의${sub}` : ''}`;
    if (x.level === 'mok') return `${k}목${sub ? `의${sub}` : ''}`;
    return x.label;
  }).join('');
}

/** 노드 전체(자손 포함)를 문단 글로 */
export function fullLines(n, { tags = false } = {}) {
  const t = (s) => (tags ? s : stripTags(s)).trim();
  const head = n.level === 'jo' ? `${n.label}${n.title !== null ? `(${n.title})` : ''}` : n.label;
  const first = [head, t(ownText(n))].filter(Boolean).join(' ');
  const out = [{ level: n.level, text: first }];
  for (const c of n.children) out.push(...fullLines(c, { tags }));
  return out;
}

/** 문서 순서상 노드(자손 포함)의 마지막 문단 번호 */
export function lastPara(n) {
  let m = Math.max(...n.paras, ...(n.tables || []));
  for (const c of n.children) m = Math.max(m, lastPara(c));
  return m;
}

export function keyCompare(a, b) {
  const pa = splitKey(a); const pb = splitKey(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? -1; const y = pb[i] ?? -1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
function splitKey(k) {
  const [base, nth] = k.split('#');
  const parts = base.split('-').map((s) => (/^\d+$/.test(s) ? Number(s) : GANADA.indexOf(s) + 1));
  if (nth) parts.push(-0.5 + nth / 1000); // 겹친 번호는 제2조와 제2조의2 사이에
  return parts;
}
