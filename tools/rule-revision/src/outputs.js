// 산출물: 개정원문(태그 넣기), 신구조문대비표, 개정문, 개정이유(의결안)
import { tag, mergeTrailingTag, hasTagForDate, fmtDate, fmtKoreanDate, norm, stripTags } from './tags.js';
import { cmpText, fullLines, lastPara, keyCompare, location } from './rule.js';
import { hunks, wordDiff, tokenize } from './compare.js';
import { appendText, insertParaAfter, replaceInPara, lastCharPr, paraText } from './hwpx.js';

export const DEFAULT_OPTIONS = {
  revisionDate: null, // 개정일(필수)
  enforceDate: null, // 시행일(없으면 "공포한 날")
  docKind: '규정', // 개정문 머리 "규정 제 호"
  tagStyle: 0, // 0: <개정 …>, 1: (개정 …)
  hangBase: true, // 호·목 개정 시 태그를 항(항이 없으면 조)에 붙임(KISTI setup.ini HANG_BASE=1)
  makeHyphen: true, // 신구대비표 개정안 열에서 바뀌지 않은 글자를 －로
  tagColor: null, // 새 태그 글자색(예: '#0000FF'), null이면 본문과 같게
  addHistory: true, // 규정 머리의 연혁에 "개정 날짜" 줄 추가
};

const INDENT = { jo: '', hang: '', ho: ' ', mok: '  ', se: '   ' };

// ---------------------------------------------------------------- 조사
const DIGIT_JONG = [21, 8, 0, 16, 0, 0, 1, 8, 8, 0];
function jong(word) {
  const s = word.replace(/["“”'‘’」』)\]>\s.,]+$/g, '');
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s.charCodeAt(i);
    if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28;
    if (c >= 48 && c <= 57) return DIGIT_JONG[c - 48];
    if (/[a-z]/i.test(s[i])) return /[lmnr]/i.test(s[i]) ? 4 : 0;
  }
  return 0;
}
export const eulReul = (w) => (jong(w) ? '을' : '를');
export const ro = (w) => { const j = jong(w); return j && j !== 8 ? '으로' : '로'; };
const q = (s) => `“${s}”`;

// ---------------------------------------------------------------- 1. 개정원문
/**
 * 개정안 HWPX에 개정 태그와 연혁을 넣는다(문서 객체를 직접 고침).
 * paras: doc.paragraphs() 결과(parseRule에 넣은 것과 같은 배열)
 * 반환: 넣은 내용 목록(미리보기용)
 */
export function applyTags(doc, paras, rule, changes, options) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const date = o.revisionDate;
  const log = [];
  const targets = new Map(); // paragraph index -> kind
  const after = []; // [{afterIdx, text}]

  for (const c of changes) {
    if (c.kind === '삭제') {
      if (c.rev) {
        const i = c.rev.paras[0];
        const t = paras[i].text;
        if (hasTagForDate(t, date)) continue;
        const s = /삭\s*제\s*$/.test(stripTags(t).trim()) ? `<${fmtDate(date)}>` : `${/\s$/.test(t) || !t ? '' : ' '}${tag('삭제', date)}`;
        addRun(i, s); log.push(`${c.loc}: ${s.trim()}`);
      } else {
        // 통째로 빠진 항목: 번호를 되살려 "삭제<날짜>"를 넣는다
        const anchor = restoreAnchor(c);
        if (anchor !== null) {
          const label = c.cur.level === 'jo' ? `${c.cur.label}` : `${INDENT[c.cur.level]}${c.cur.label}`;
          after.push({ afterIdx: anchor, text: `${label} ${tag('삭제', date)}`, note: `${c.loc}: 번호를 되살려 삭제 표시` });
        }
      }
      continue;
    }
    if (c.kind === '본조신설' || c.kind === '제목개정') {
      const text = tag(c.kind, date);
      after.push({ afterIdx: lastPara(c.rev), fromIdx: c.rev.paras[0], text, note: `${c.loc}: ${text}` });
      continue;
    }
    // 개정·신설
    let target = c.rev;
    let kind = c.kind;
    if (o.hangBase && ['ho', 'mok', 'se'].includes(c.level)) {
      while (target.parent && !['hang', 'jo'].includes(target.level)) target = target.parent;
      if (target !== c.rev) kind = '개정';
    }
    const i = target.paras[target.paras.length - 1];
    const prev = targets.get(i);
    if (!prev || (prev === '개정' && kind === '신설' && target === c.rev)) targets.set(i, kind);
  }

  for (const [i, kind] of targets) {
    const t = paras[i].text;
    if (hasTagForDate(t, date)) continue;
    const merged = mergeTrailingTag(t, kind, date);
    if (merged && merged.already) continue;
    if (merged && replaceInPara(paras[i].p, merged.from.trim(), merged.to.trim())) {
      log.push(`${short(t)}: ${merged.to.trim()}`);
      continue;
    }
    const s = `${/\s$/.test(t) ? '' : ' '}${tag(kind, date, { style: o.tagStyle })}`;
    addRun(i, s); log.push(`${short(t)}: ${s.trim()}`);
  }

  // 문단 넣기(뒤에서부터 넣어야 앞 번호가 안 바뀌지만, 문단 객체로 넣으므로 순서만 맞춘다)
  const lastInserted = new Map();
  for (const a of after.sort((x, y) => x.afterIdx - y.afterIdx)) {
    if (paras.slice(a.fromIdx ?? a.afterIdx + 1, a.afterIdx + 3).some((p) => p.text.trim() === a.text.trim())) continue;
    const base = paras[a.afterIdx];
    const anchorP = lastInserted.get(a.afterIdx) || base.p;
    const n = insertParaAfter(doc.sectionRoot(base.section), anchorP, a.text, tagCharPr(base.p));
    lastInserted.set(a.afterIdx, n);
    log.push(a.note);
  }

  if (o.addHistory && rule.history.length && !rule.history.some((h) => hasTagForDate(h.text, date))) {
    const h = rule.history[rule.history.length - 1];
    const line = historyLine(h.text, date);
    insertParaAfter(doc.sectionRoot(paras[h.idx].section), paras[h.idx].p, line);
    log.unshift(`연혁: ${line.trim()}`);
  }
  return log;

  function tagCharPr(p) { return o.tagColor ? doc.charPr(lastCharPr(p), { color: o.tagColor }) : lastCharPr(p); }
  function addRun(i, s) { appendText(paras[i].p, s, tagCharPr(paras[i].p)); }
  function restoreAnchor(c) {
    // 같은 부모 아래 바로 앞 형제(개정안 기준)의 마지막 문단 뒤
    const parent = c.parentRev;
    const sibs = parent ? parent.children : rule.articles;
    const before = sibs.filter((s) => keyCompare(s.key, c.cur.key) < 0);
    if (before.length) return lastPara(before[before.length - 1]);
    if (parent) return parent.paras[parent.paras.length - 1];
    return null;
  }
}

const short = (t) => (stripTags(t).trim().slice(0, 18) + (t.length > 18 ? '…' : ''));

/** 기존 연혁 줄 모양을 따라 새 줄을 만든다: "개정 2020. 7. 24" → "개정 2025. 12. 11" */
export function historyLine(sample, date) {
  const m = /(\d{4})(\s*[.\-/]\s*)(\d{1,2})(\s*[.\-/]\s*)(\d{1,2})(\s*\.?)/.exec(sample);
  const d = fmtDate(date).match(/\d+/g);
  let out = sample;
  if (m) {
    const pad = (n, s) => (s.length === 2 && s[0] === '0' ? String(n).padStart(2, '0') : String(n));
    out = sample.replace(m[0], `${d[0]}${m[2]}${pad(d[1], m[3])}${m[4]}${pad(d[2], m[5])}${m[6]}`);
  }
  return out.replace(/(제|전부\s*개|일부\s*개|전문\s*개|부분\s*개|전면\s*개)(\s*)정/, '개$2정').replace(/^(\s*[ㆍ·(\[]?\s*)(폐\s*지|시\s*행)/, '$1개정');
}

// ---------------------------------------------------------------- 글자 단위 비교(신구대비표용)
export function charDiff(a, b) {
  const x = [...a]; const y = [...b];
  const n = x.length; const m = y.length;
  if (n * m > 4e6) return [{ op: '-', text: a }, { op: '+', text: b }];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = []; let i = 0; let j = 0;
  const push = (op, t) => { const l = out[out.length - 1]; if (l && l.op === op) l.text += t; else out.push({ op, text: t }); };
  while (i < n && j < m) {
    if (x[i] === y[j]) { push('=', x[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { push('-', x[i]); i++; } else { push('+', y[j]); j++; }
  }
  while (i < n) push('-', x[i++]);
  while (j < m) push('+', y[j++]);
  return cleanup(out);
}

// 바뀐 곳 사이에 낀 1글자짜리 같은 부분(공백 제외)은 바뀐 것으로 합쳐 읽기 쉽게 한다
function cleanup(d) {
  const out = [];
  for (let k = 0; k < d.length; k++) {
    const s = d[k];
    if (s.op === '=' && [...s.text].length === 1 && /\S/.test(s.text) && k > 0 && k < d.length - 1 && d[k - 1].op !== '=' && d[k + 1].op !== '=') {
      out.push({ op: '-', text: s.text }, { op: '+', text: s.text });
    } else out.push({ ...s });
  }
  const merged = [];
  // 같은 종류끼리 다시 모으되 '-'를 '+'보다 앞에 둔다
  let buf = null;
  for (const s of out) {
    if (s.op === '=') { if (buf) { merged.push(...buf); buf = null; } merged.push(s); continue; }
    if (!buf) buf = [{ op: '-', text: '' }, { op: '+', text: '' }];
    buf[s.op === '-' ? 0 : 1].text += s.text;
  }
  if (buf) merged.push(...buf);
  return merged.filter((s) => s.text);
}

const hyphen = (s) => s.replace(/[^\s.,·ㆍ:;!?()「」“”"'‘’<>\[\]]/g, '－');

// ---------------------------------------------------------------- 2. 신구조문대비표
/**
 * 반환: {rows:[{left:[para], right:[para]}]} para = {runs:[{text, style}]}
 */
export function comparisonRows(cur, rev, changes, options) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const changed = new Map(); // node -> [change]
  const touch = new Set();
  for (const c of changes) {
    for (const n of [c.cur, c.rev]) {
      if (!n) continue;
      if (!changed.has(n)) changed.set(n, []);
      changed.get(n).push(c);
      for (let x = n; x; x = x.parent) touch.add(x);
    }
  }
  const joKeys = [...new Set(changes.map((c) => top(c.cur || c.rev).key))].sort(keyCompare);
  const curJo = new Map(cur.articles.map((a) => [a.key, a]));
  const revJo = new Map(rev.articles.map((a) => [a.key, a]));
  const rows = [];
  for (const k of joKeys) {
    const a = curJo.get(k); const b = revJo.get(k);
    const left = []; const right = [];
    walkPair(a, b, left, right);
    rows.push({ left: joinLines(left), right: joinLines(right) });
  }
  return rows;

  function walkPair(a, b, left, right) {
    const ca = a && changed.get(a) || [];
    const cb = b && changed.get(b) || [];
    const kinds = new Set([...ca, ...cb].filter((c) => c.cur === a && c.rev === b || (c.cur === a && !c.rev) || (!c.cur && c.rev === b) || (c.cur === a && c.rev === b)).map((c) => c.kind));
    if (!a || (a.deleted && b && !b.deleted)) { // 신설
      left.push(P([{ text: `${INDENT[b.level]}${b.level === 'jo' ? '<본조신설>' : '<신  설>'}` }]));
      for (const l of fullLines(b)) right.push(P([{ text: INDENT[l.level] }, { text: l.text, style: 'u' }]));
      return;
    }
    if (!b || (b.deleted && !a.deleted)) { // 삭제
      for (const l of fullLines(a)) left.push(P([{ text: INDENT[l.level] }, { text: l.text, style: 'u' }]));
      right.push(P([{ text: `${INDENT[a.level]}<삭  제>` }]));
      return;
    }
    const head = (n, side) => {
      if (n.level !== 'jo') return [{ text: INDENT[n.level] + n.label }];
      if (n.title === null) return [{ text: n.label }];
      if (!kinds.has('제목개정')) return [{ text: `${n.label}(${n.title})` }];
      const d = charDiff(norm(a.title), norm(b.title));
      return [{ text: `${n.label}(` }, ...side(d), { text: ')' }];
    };
    const leftSide = (d) => d.filter((s) => s.op !== '+').map((s) => ({ text: s.text, style: s.op === '-' ? 'u' : undefined }));
    const rightSide = (d) => d.filter((s) => s.op !== '-').map((s) => ({ text: s.op === '=' && o.makeHyphen ? hyphen(s.text) : s.text, style: s.op === '+' ? 'u' : undefined }));
    const rightTitle = (d) => d.filter((s) => s.op !== '-').map((s) => ({ text: s.text, style: s.op === '+' ? 'u' : undefined }));

    if (kinds.has('개정')) {
      const d = charDiff(cmpText(a), cmpText(b));
      left.push(P([...head(a, leftSide), { text: ' ' }, ...leftSide(d)]));
      right.push(P([...head(b, rightTitle), { text: ' ' }, ...rightSide(d)]));
    } else if (touch.has(a) || touch.has(b)) {
      const hasOwn = cmpText(a) !== '';
      left.push(P([...head(a, leftSide), { text: hasOwn ? ' (생 략)' : '' }]));
      right.push(P([...head(b, rightTitle), { text: hasOwn ? ' (현행과 같음)' : '' }]));
      // 조 줄에 첫 항이 붙어 있으면(제3조(적용범위) ① …) 다음 줄과 합친다
      if (!hasOwn && a.level === 'jo' && b.children[0] && b.children[0].paras[0] === b.paras[0]) { left[left.length - 1].joinNext = true; right[right.length - 1].joinNext = true; }
    }
    // 자식
    const am = new Map(a.children.map((x) => [x.key, x]));
    const bm = new Map(b.children.map((x) => [x.key, x]));
    const keys = [...new Set([...am.keys(), ...bm.keys()])].sort(keyCompare);
    let same = [];
    const flush = () => {
      if (!same.length) return;
      const lv = same[0].level;
      const lab = same.length === 1 ? same[0].label : `${same[0].label} ～ ${same[same.length - 1].label}`;
      left.push(P([{ text: `${INDENT[lv]}${lab} (생 략)` }]));
      right.push(P([{ text: `${INDENT[lv]}${lab} (현행과 같음)` }]));
      same = [];
    };
    for (const k of keys) {
      const x = am.get(k); const y = bm.get(k);
      if (x && y && !touch.has(x) && !touch.has(y)) { if (!x.deleted) same.push(x); continue; }
      if (x && !y && x.deleted) continue;
      flush();
      walkPair(x, y, left, right);
    }
    flush();
  }
}

function joinLines(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.joinNext && list[i + 1]) {
      const nx = list[++i];
      out.push(P([...p.runs, { text: ' ' }, ...nx.runs.map((r, k) => (k === 0 ? { ...r, text: r.text.replace(/^\s+/, '') } : r))]));
    } else out.push(p);
  }
  return out;
}

const P = (runs) => ({ runs: runs.filter((r) => r.text !== '') });
const top = (n) => { let x = n; while (x.parent) x = x.parent; return x; };

export function comparisonBlocks(title, rows) {
  return [
    { type: 'p', runs: [{ text: '신 ․ 구조문 대비표' }], align: 'CENTER', size: 1600, bold: true },
    { type: 'p', runs: [{ text: `[${title}]` }] },
    {
      type: 'table', widths: [44, 44, 12], header: 1,
      rows: [
        [{ runs: [{ text: '현   행' }], align: 'CENTER', valign: 'CENTER' }, { runs: [{ text: '개 정 안' }], align: 'CENTER', valign: 'CENTER' }, { runs: [{ text: '비 고' }], align: 'CENTER', valign: 'CENTER' }],
        ...rows.map((r) => [{ paras: r.left }, { paras: r.right }, { paras: [{ runs: [] }] }]),
      ],
    },
  ];
}

// ---------------------------------------------------------------- 3. 개정문
/** 반환: [{text, kind:'head'|'title'|'intro'|'line'|'body'|'addenda'}] */
export function amendmentLines(cur, rev, changes, paras, revParas, options) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const out = [];
  const title = rev.title || cur.title;
  out.push({ kind: 'head', text: `${o.docKind}  제        호` });
  out.push({ kind: 'title', text: `${title} 일부개정규정안` });
  out.push({ kind: 'intro', text: `${title} 일부를 다음과 같이 개정한다.` });
  for (const c of changes) {
    const loc = c.loc;
    if (c.kind === '삭제') { out.push({ kind: 'line', text: `${loc}${eulReul(loc)} 삭제한다.` }); continue; }
    if (c.kind === '신설' || c.kind === '본조신설') {
      out.push({ kind: 'line', text: `${loc}${eulReul(loc)} 다음과 같이 신설한다.` });
      for (const l of fullLines(c.rev)) out.push({ kind: 'body', text: INDENT[l.level] + l.text });
      continue;
    }
    if (c.kind === '제목개정') {
      out.push({ kind: 'line', text: `${c.rev.label}의 제목 ${clauses(hunks(c.diff), norm(c.cur.title), true)}` });
      continue;
    }
    // 개정
    const n = c.rev;
    const part = n.children.length ? (n.children[0].level === 'mok' ? ' 각 목 외의 부분' : n.children[0].level === 'ho' ? ' 각 호 외의 부분' : '') : '';
    const hs = hunks(c.diff);
    const oldT = cmpText(c.cur); const newT = cmpText(n);
    // 현행 글의 대부분을 갈아엎은 경우에만 전체를 다시 쓴다("직원"→"임직원" 같은 한 낱말은 "… 중"으로)
    const oldChanged = hs.reduce((s, h) => s + h.before.length, 0);
    if (hs.length > 3 || !oldT || oldChanged > oldT.length * 0.6) {
      const where = `${loc}${part}`;
      out.push({ kind: 'line', text: `${where}${eulReul(where)} 다음과 같이 한다.` });
      out.push({ kind: 'body', text: `${INDENT[n.level]}${n.level === 'jo' ? `${n.label}${n.title !== null ? `(${n.title})` : ''}` : n.label} ${newT}` });
    } else {
      out.push({ kind: 'line', text: `${loc}${part} 중 ${clauses(hs, oldT, false)}` });
    }
  }
  // 부칙: 개정안에 새로 생긴 부칙을 쓰고, 없으면 시행일 문장을 만든다
  out.push({ kind: 'addenda-title', text: '부      칙' });
  const curTitles = new Set(cur.addenda.map((a) => norm(paras[a.paras[0]].text)));
  const fresh = rev.addenda.filter((a) => !curTitles.has(norm(revParas[a.paras[0]].text)));
  if (fresh.length) {
    for (const i of fresh[fresh.length - 1].paras.slice(1)) out.push({ kind: 'addenda', text: stripTags(revParas[i].text).trim() });
  } else {
    out.push({ kind: 'addenda', text: `이 ${o.docKind}${o.docKind.endsWith('칙') ? '은' : '은'} ${o.enforceDate ? `${fmtKoreanDate(o.enforceDate)}부터` : '공포한 날부터'} 시행한다.` });
  }
  return out;
}

/** “A”를 “B”로 하고, “C”를 삭제한다. */
function clauses(hs, oldText, isTitle) {
  const parts = hs.map((h) => {
    let A = h.before; let B = h.after;
    if (!A) { // 끼워 넣기: 앞 낱말을 붙여서 바꾼다
      const prev = (h.prev || '').trim();
      if (prev) { A = prev; B = `${prev} ${h.after}`; } else { const nx = (h.next || '').trim(); A = nx; B = `${h.after} ${nx}`; }
    }
    const many = countOf(oldText, A) > 1;
    return { A, B, del: !h.after, many };
  });
  return parts.map((p, i) => {
    const last = i === parts.length - 1;
    const each = p.many ? '각각 ' : '';
    if (p.del) return `${q(p.A)}${eulReul(p.A)} ${each}삭제${last ? '한다.' : '하고,'}`;
    return `${q(p.A)}${eulReul(p.A)} ${each}${q(p.B)}${ro(p.B)} ${last ? '한다.' : '하고,'}`;
  }).join(' ');
}
const countOf = (s, w) => (w ? s.split(w).length - 1 : 0);

export function amendmentBlocks(lines) {
  return lines.map((l) => {
    if (l.kind === 'title') return { type: 'p', runs: [{ text: l.text }], align: 'CENTER', size: 1400, bold: true };
    if (l.kind === 'addenda-title') return { type: 'p', runs: [{ text: l.text }], align: 'CENTER', bold: true };
    if (l.kind === 'head') return { type: 'p', runs: [{ text: l.text }] };
    return { type: 'p', runs: [{ text: l.text }] };
  });
}

// ---------------------------------------------------------------- 4. 개정이유(의결안)
export function summarize(changes) {
  const byJo = new Map();
  for (const c of changes) {
    const j = top(c.rev || c.cur);
    const t = j.title ?? (c.cur ? top(c.cur).title : null);
    if (!byJo.has(j.key)) byJo.set(j.key, { jo: { ...j, title: t }, kinds: new Set() });
    byJo.get(j.key).kinds.add(c.kind === '본조신설' ? '신설' : c.kind === '제목개정' ? '제목 개정' : c.kind);
  }
  const G = '가나다라마바사아자차카타파하';
  return [...byJo.values()].sort((x, y) => keyCompare(x.jo.key, y.jo.key)).map((v, i) => {
    const t = v.jo.title ? `(${v.jo.title})` : '';
    return `${G[i % G.length]}. ${v.jo.label}${t}: ${[...v.kinds].join(', ')}`;
  });
}

export function reasonBlocks({ title, revisionDate, reason, mainPoints, references }) {
  const date = revisionDate ? fmtKoreanDate(revisionDate) : '     년    월    일';
  return [
    { type: 'p', runs: [{ text: `${title} 일부개정(안)` }], align: 'CENTER', size: 1600, bold: true },
    {
      type: 'table', widths: [30, 70], rows: [
        [{ runs: [{ text: '의안번호' }], align: 'CENTER' }, { runs: [{ text: '제      호' }] }],
        [{ runs: [{ text: '제 출 자' }], align: 'CENTER' }, { runs: [{ text: '위 원 장' }] }],
        [{ runs: [{ text: '제출년월일' }], align: 'CENTER' }, { runs: [{ text: date }] }],
      ],
    },
    { type: 'p', runs: [{ text: '' }] },
    { type: 'p', runs: [{ text: '1. 의결주문' }], bold: true },
    { type: 'p', runs: [{ text: ` ${title} 일부개정(안)을 원안대로 심의·의결한다.` }] },
    { type: 'p', runs: [{ text: '2. 제안이유' }], bold: true },
    ...(reason || '○ ').split('\n').map((l) => ({ type: 'p', runs: [{ text: ` ${l}` }] })),
    { type: 'p', runs: [{ text: '3. 주요내용' }], bold: true },
    ...mainPoints.map((l) => ({ type: 'p', runs: [{ text: ` ${l}` }] })),
    { type: 'p', runs: [{ text: '4. 참고사항' }], bold: true },
    ...(references || [' 가. 신․구조문 대비표 : 별첨1', ' 나. 관련규정 : 별첨2']).map((l) => ({ type: 'p', runs: [{ text: l }] })),
  ];
}

export { location, paraText, tokenize, wordDiff };
