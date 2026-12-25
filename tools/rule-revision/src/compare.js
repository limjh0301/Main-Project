// 현행 규정과 개정안을 조·항·호·목 단위로 맞대어 바뀐 곳을 찾는다
import { cmpText, keyCompare, lastPara, location } from './rule.js';
import { norm } from './tags.js';

/**
 * 반환: {changes:[change], warnings:[string], terms:[{from,to,remaining:[...]}]}
 * change: {kind:'개정'|'신설'|'본조신설'|'삭제'|'제목개정', level, cur, rev, loc, diff?}
 */
export function compareRules(cur, rev) {
  const changes = [];
  const warnings = [];
  for (const [name, rule] of [['현행 규정', cur], ['개정안', rev]]) {
    if (rule.duplicates.length) warnings.push(`${name}에 같은 번호가 두 번 이상 나옵니다: ${[...new Set(rule.duplicates.map(location))].join(', ')}. 나온 순서대로 맞대어 비교했으니 결과를 확인하세요.`);
  }
  mergeList(cur.articles, rev.articles, null);

  // 조 번호가 통째로 밀린 경우(사이에 끼워 넣고 번호를 다시 매김)
  const curByText = new Map(cur.articles.filter((a) => cmpText(a) || a.children.length).map((a) => [sig(a), a]));
  for (const b of rev.articles) {
    const a = curByText.get(sig(b));
    if (a && a.key !== b.key && keyCompare(a.key, b.key) < 0 && !a.deleted) {
      warnings.push(`현행 ${a.label}의 내용이 개정안 ${b.label}에 있습니다. 조 번호를 새로 매기지 말고 가지번호(예: ${a.label}의2)로 끼워 넣으세요. 지금 상태로는 뒤 조문이 모두 개정된 것으로 나옵니다.`);
      break;
    }
  }
  for (const c of changes) if (c.kind === '삭제' && !c.rev) {
    warnings.push(`${c.loc}: 개정안에서 통째로 빠졌습니다. 삭제는 번호를 남기고 내용만 지우는 것이 원칙입니다(예: "${c.cur.label} 삭제"). 삭제로 처리했습니다.`);
  }
  return { changes, warnings, terms: termCheck(changes, rev) };

  function mergeList(as, bs, parentRev) {
    const am = new Map(as.map((a) => [a.key, a]));
    const bm = new Map(bs.map((b) => [b.key, b]));
    const keys = [...new Set([...as.map((a) => a.key), ...bs.map((b) => b.key)])].sort(keyCompare);
    for (const k of keys) {
      const a = am.get(k); const b = bm.get(k);
      if (a && b) pair(a, b);
      else if (b) changes.push(mkChange(b.level === 'jo' ? '본조신설' : '신설', null, b));
      else if (!a.deleted) changes.push(mkChange('삭제', a, null, parentRev));
    }
  }

  function pair(a, b) {
    if (b.deleted && !a.deleted) { changes.push(mkChange('삭제', a, b)); return; }
    if (b.deleted && a.deleted) return;
    if (a.deleted && !b.deleted) { changes.push(mkChange(b.level === 'jo' ? '본조신설' : '신설', a, b)); return; }
    if (a.level === 'jo' && norm(a.title || '') !== norm(b.title || '')) {
      changes.push({ ...mkChange('제목개정', a, b), diff: wordDiff(norm(a.title || ''), norm(b.title || '')) });
    }
    if (cmpText(a) !== cmpText(b)) {
      changes.push({ ...mkChange('개정', a, b), diff: wordDiff(cmpText(a), cmpText(b)) });
    }
    mergeList(a.children, b.children, b);
  }
}

function mkChange(kind, cur, rev, parentRev) {
  const n = rev || cur;
  return { kind, level: n.level, cur, rev, loc: location(n), parentRev: parentRev || (rev && rev.parent) || null };
}

/**
 * 비교하지 않는 표·별표·서식이 바뀌었는지 살펴 경고만 만든다(대비표·개정문에는 나오지 않으므로).
 * cur, rev: {paras, rule}
 */
export function uncomparedWarnings(cur, rev) {
  const squash = (s) => norm(s).replace(/\s/g, '');
  const tables = (side, n) => side.paras.slice(n.paras[0], lastPara(n) + 1).map((p) => squash(p.tableText || '')).join('|');
  const out = [];
  const jos = new Map(cur.rule.articles.map((a) => [a.key, a]));
  const locs = rev.rule.articles.filter((b) => jos.has(b.key) && tables(cur, jos.get(b.key)) !== tables(rev, b)).map(location);
  if (locs.length) out.push(`조문에 딸린 표가 바뀌었습니다: ${locs.join(', ')}. 표 안의 글은 비교하지 않아 대비표와 개정문에 나오지 않으니 직접 확인하세요.`);

  const appendices = (side) => {
    const m = new Map();
    for (const b of side.rule.appendices) {
      const k = squash(b.title);
      const body = b.paras.slice(1).map((i) => squash(side.paras[i].text) + squash(side.paras[i].tableText || '')).join('|');
      m.set(k, { title: norm(b.title), body: `${m.get(k)?.body || ''}${body}` });
    }
    return m;
  };
  const a = appendices(cur); const b = appendices(rev);
  const names = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.body !== b.get(k)?.body)
    .map((k) => (!a.has(k) ? `${b.get(k).title}(새로 생김)` : !b.has(k) ? `${a.get(k).title}(빠짐)` : b.get(k).title));
  if (names.length) out.push(`별표·서식이 바뀌었습니다: ${names.join(', ')}. 별표·서식은 대비표에 넣지 않으며 개정문에도 자동으로 쓰지 않으니, 개정문에 직접 적어 주세요.`);
  return out;
}

const sig = (n) => [n.title, cmpText(n), ...n.children.map(cmpText)].join('|');

// ---------------------------------------------------------------- 낱말 비교
export function tokenize(s) { return s.split(/(\s+)/).filter((x) => x !== ''); }

/** 낱말(공백 포함) 단위 LCS. 반환: [{op:'=', text}|{op:'-', text}|{op:'+', text}] */
export function wordDiff(a, b) {
  const x = tokenize(a); const y = tokenize(b);
  const n = x.length; const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  let i = 0; let j = 0;
  const push = (op, t) => { const l = out[out.length - 1]; if (l && l.op === op) l.text += t; else out.push({ op, text: t }); };
  while (i < n && j < m) {
    if (x[i] === y[j]) { push('=', x[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { push('-', x[i]); i++; } else { push('+', y[j]); j++; }
  }
  while (i < n) push('-', x[i++]);
  while (j < m) push('+', y[j++]);
  return out;
}

/**
 * 바뀐 덩어리 목록: [{before, after, prev, next}] (공백 정리됨)
 * 같은 자리의 삭제+추가를 한 덩어리로 묶는다.
 */
export function hunks(diff) {
  const out = []; let h = null; let prev = '';
  for (const d of diff) {
    if (d.op === '=') {
      if (h) { if (/^\s+$/.test(d.text)) { h.gap += d.text; continue; } h.next = d.text; out.push(h); h = null; }
      prev = d.text;
    } else {
      if (!h) h = { before: '', after: '', prev, next: '', gap: '' };
      if (h.gap) { h.before += h.gap; h.after += h.gap; h.gap = ''; }
      if (d.op === '-') h.before += d.text; else h.after += d.text;
    }
  }
  if (h) out.push(h);
  return out.map((x) => ({ before: x.before.trim(), after: x.after.trim(), prev: x.prev, next: x.next }));
}

// ---------------------------------------------------------------- 용어 누락 점검
/** 한 낱말이 다른 낱말로 바뀐 경우, 개정안에 옛 낱말이 남아 있는 곳을 찾는다 */
function termCheck(changes, rev) {
  const pairs = new Map();
  for (const c of changes) {
    if (c.kind !== '개정' && c.kind !== '제목개정') continue;
    for (const h of hunks(c.diff)) {
      const from = core(h.before); const to = core(h.after);
      if (!from || !to || from === to || from.length < 2) continue;
      const k = `${from}→${to}`;
      if (!pairs.has(k)) pairs.set(k, { from, to, where: [] });
      pairs.get(k).where.push(c.loc);
    }
  }
  const out = [];
  for (const p of pairs.values()) {
    // 새 낱말 안에 옛 낱말이 들어 있는 경우("직원"→"직원등")를 빼고 센다
    const remaining = searchRule(rev, p.from).filter((r) => r.text.split(p.to).join('').includes(p.from));
    if (remaining.length) out.push({ ...p, remaining });
  }
  return out;
}

// 조사·문장부호를 뗀 낱말 몸통(“직원은” → “직원”)
const JOSA = /(으로써|으로서|에서는|에게는|으로|에서|에게|까지|부터|이나|이며|이고|하고|과|와|은|는|이|가|을|를|의|에|도|만|로)$/;
function core(s) {
  const t = s.replace(/["“”'‘’「」『』()[\]<>.,·ㆍ:;]/g, ' ').trim();
  if (!t || /\s/.test(t)) return ''; // 여러 낱말이 바뀐 것은 문장 고침으로 보고 용어 점검에서 뺀다
  return t.replace(JOSA, '') || t;
}

/** 개정안 전체에서 낱말 찾기 → [{loc, text}] */
export function searchRule(rule, word) {
  const out = [];
  if (!word) return out;
  for (const n of rule.all) {
    if (n.deleted) continue;
    const s = norm(`${n.title || ''} ${n.text}`);
    if (s.includes(word)) out.push({ loc: location(n), text: s });
  }
  return out;
}
