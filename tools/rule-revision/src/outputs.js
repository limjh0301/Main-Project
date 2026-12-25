// 산출물: 개정원문(태그 넣기), 신구조문대비표, 개정문, 개정이유(의결안)
import { tag, draftTag, mergeTrailingTag, hasDate, hasTagForDate, fmtDate, fmtKoreanDate, norm, stripTags } from './tags.js';
import { cmpText, ownText, fullLines, lastPara, keyCompare, location } from './rule.js';
import { hunks, wordDiff, tokenize } from './compare.js';
import { attr, setAttr } from './xml.js';
import { appendText, insertParaAfter, insertStyledAfter, replaceInPara, lastCharPr, paraText, colorRanges } from './hwpx.js';

export const DEFAULT_OPTIONS = {
  revisionDate: null, // 개정일(필수)
  enforceDate: null, // 시행일(없으면 "공포한 날")
  docKind: '규정', // 개정문 머리 "규정 제 호"
  tagStyle: 0, // 0: <개정 …>, 1: (개정 …)
  hangBase: true, // 호·목 개정 시 태그를 항(항이 없으면 조)에 붙임(기존 편집기 설정 HANG_BASE=1)
  makeHyphen: true, // 신구대비표 개정안 열에서 바뀌지 않은 글자를 －로
  tagColor: null, // 새 태그 글자색(예: '#0000FF'), null이면 본문과 같게
  addHistory: true, // 규정 머리의 연혁에 "개정 날짜" 줄 추가
  addAddenda: true, // 개정안에 새 부칙이 없으면 개정원문에 부칙 추가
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
export const BLUE = '#0000FF';
/**
 * 개정안 HWPX에 개정 태그와 연혁을 넣는다(문서 객체를 직접 고침).
 * paras: doc.paragraphs() 결과(parseRule에 넣은 것과 같은 배열)
 * tagStyle 2(결재용): 날짜 없는 태그(<개정>, [본조신설] …)를 파란 글씨로 넣고, 바뀐 글도 파랗게 칠한다.
 * cur: 현행 규정(parseRule 결과). 주면 새 부칙이 있는지 견주어 없을 때 부칙을 넣는다.
 * 반환: 넣은 내용 목록(미리보기용)
 */
export function applyTags(doc, paras, rule, changes, options, cur = null) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const draft = isDraft(o);
  const date = o.revisionDate;
  const color = o.tagColor || (draft ? BLUE : null);
  const T = (kind) => (draft ? draftTag(kind) : tag(kind, date, { style: o.tagStyle }));
  const has = (t, kind) => (draft ? t.trimEnd().endsWith(draftTag(kind)) : hasTagForDate(t, date));
  const log = [];
  const targets = new Map(); // paragraph index -> kind
  const after = []; // [{afterIdx, text}]

  if (draft) paintChanges(doc, paras, changes);
  else datePending(); // 결재용으로 만든 파일을 다시 넣으면 날짜 없는 태그에 날짜를 넣는다

  for (const c of changes) {
    if (c.kind === '삭제') {
      if (c.rev) {
        const i = c.rev.paras[0];
        const t = paras[i].text;
        if (has(t, '삭제')) continue;
        const ends = /삭\s*제\s*$/.test(stripTags(t).trim());
        if (draft && ends && replaceInPara(paras[i].p, t.trim().match(/삭\s*제$/)[0], '<삭제>', t.trimEnd().search(/삭\s*제$/))) { log.push(`${c.loc}: <삭제>`); continue; }
        const s = !draft && ends ? `<${fmtDate(date)}>` : `${/\s$/.test(t) || !t ? '' : ' '}${T('삭제')}`;
        addRun(i, s); log.push(`${c.loc}: ${s.trim()}`);
      } else {
        // 통째로 빠진 항목: 번호를 되살려 "삭제<날짜>"를 넣는다
        const anchor = restoreAnchor(c);
        if (anchor !== null) {
          after.push({ afterIdx: anchor.idx, model: anchor.model, text: `${INDENT[c.cur.level]}${c.cur.label} ${T('삭제')}`, note: `${c.loc}: 번호를 되살려 삭제 표시` });
        } else log.push(`${c.loc}: 넣을 자리를 찾지 못해 삭제 표시를 넣지 못함`);
      }
      continue;
    }
    if (c.kind === '본조신설' || c.kind === '제목개정') {
      const text = T(c.kind);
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
    if (has(t, kind)) continue;
    if (!draft) {
      const merged = mergeTrailingTag(t, kind, date);
      if (merged && merged.already) continue;
      if (merged && replaceInPara(paras[i].p, merged.from, merged.to, merged.index)) {
        log.push(`${short(t)}: ${merged.to}`);
        continue;
      }
    }
    const s = `${/\s$/.test(t) ? '' : ' '}${T(kind)}`;
    addRun(i, s); log.push(`${short(t)}: ${s.trim()}`);
  }

  // 문단 넣기(뒤에서부터 넣어야 앞 번호가 안 바뀌지만, 문단 객체로 넣으므로 순서만 맞춘다)
  const lastInserted = new Map();
  for (const a of after.sort((x, y) => x.afterIdx - y.afterIdx)) {
    if (paras.slice(a.fromIdx ?? a.afterIdx + 1, a.afterIdx + 3).some((p) => p.text.trim() === a.text.trim())) continue;
    const base = paras[a.afterIdx];
    const anchorP = lastInserted.get(a.afterIdx) || base.p;
    const model = a.model || base.p;
    const n = insertStyledAfter(doc.sectionRoot(base.section), anchorP, a.text, tagCharPr(model), model);
    lastInserted.set(a.afterIdx, n);
    log.push(a.note);
  }

  if (o.addHistory && rule.history.length) {
    const h = rule.history[rule.history.length - 1];
    const line = historyLine(h.text, draft && !date ? draftDate() : date);
    const done = draft ? rule.history.some((x) => norm(x.text) === norm(line) || /\.\s*00\.?\s*$/.test(x.text)) : rule.history.some((x) => hasDate(x.text, date));
    if (!done) {
      insertParaAfter(doc.sectionRoot(paras[h.idx].section), paras[h.idx].p, line, draft ? tagCharPr(paras[h.idx].p) : undefined);
      log.unshift(`연혁: ${line.trim()}`);
    }
  }
  if (cur) addenda();
  return log;

  function addenda() {
    const fresh = freshAddenda(cur, rule);
    if (fresh.length) {
      if (draft) for (const b of fresh) for (const i of b.paras.slice(0, ownLines(b).length)) colorRanges(doc, paras[i].p, [[0, paras[i].text.length]], color);
      return;
    }
    if (!o.addAddenda) return;
    const sample = rule.addenda[rule.addenda.length - 1];
    const text = newAddenda(cur, rule, o, draft && !date ? draftDate() : date);
    let at; let styles; let blank = true;
    if (sample) {
      // 직전 부칙 바로 뒤(별표 앞)에, 문단 모양은 직전 부칙의 같은 줄을 따라
      const own = sample.paras.slice(0, ownLines(sample).length);
      at = own[own.length - 1];
      styles = text.map((_, i) => paras[own[Math.min(i, own.length - 1)]].p);
      blank = own[0] > 0 && !paras[own[0] - 1].text.trim();
    } else {
      const jo = rule.articles[rule.articles.length - 1];
      if (!jo) return;
      const tables = rule.all.flatMap((n) => n.tables || []);
      at = Math.max(lastPara(jo), ...tables);
      styles = text.map(() => paras[lastPara(jo)].p);
    }
    const root = doc.sectionRoot(paras[at].section);
    let p = paras[at].p;
    if (blank) p = insertParaAfter(root, p, '', lastCharPr(styles[styles.length - 1]));
    text.forEach((t, i) => {
      p = insertStyledAfter(root, p, t, tagCharPr(styles[i]), styles[i]);
      if (!sample && i === 0) setAttr(p, 'paraPrIDRef', doc.paraPr(attr(p, 'paraPrIDRef'), { align: 'CENTER' }));
    });
    log.push(`부칙: ${text.map((t) => t.trim()).join(' / ')}`);
  }
  // 결재용 태그는 문단 끝에만 있다. 본문에 인용된 “<삭제>” 같은 글은 건드리지 않는다.
  function datePending() {
    const RE = /(?:<\s*(개정|신설|삭제)\s*>|\[\s*(본조신설|제목개정|전문개정)\s*\])\s*$/;
    for (const x of paras) {
      for (let m = RE.exec(x.text); m; m = RE.exec(x.text)) {
        const kind = m[1] || m[2];
        const from = m[0].trimEnd();
        const merged = m[1] && kind !== '삭제' ? mergeTrailingTag(x.text.slice(0, m.index), kind, date) : null;
        const to = merged ? merged.to : kind === '삭제' ? `삭제<${fmtDate(date)}>` : T(kind);
        const at = merged ? merged.index : m.index;
        if (!replaceInPara(x.p, x.text.slice(at, m.index + from.length), to, at)) break;
        log.push(`${short(x.text)}: ${from} → ${to}`);
        x.text = paraText(x.p);
      }
    }
    for (const h of [...rule.history, ...rule.addenda.map((b) => ({ idx: b.paras[0] }))]) {
      const x = paras[h.idx];
      const m = /\d{4}\s*\.\s*\d{1,2}\s*\.\s*00\.?/.exec(x.text);
      if (!m) continue;
      const before = x.text.trim();
      if (replaceInPara(x.p, m[0], historyLine(m[0], date), m.index)) { x.text = paraText(x.p); h.text = x.text; log.push(`${rule.history.includes(h) ? '연혁' : '부칙'}: ${before} → ${x.text.trim()}`); }
    }
  }
  function tagCharPr(p) { return color ? doc.charPr(lastCharPr(p), { color }) : lastCharPr(p); }
  function addRun(i, s) { appendText(paras[i].p, s, tagCharPr(paras[i].p)); }
  // 통째로 빠진 항목을 되살릴 자리: {idx: 이 문단 뒤에, model: 문단 모양을 따를 문단}
  function restoreAnchor(c) {
    const parent = c.parentRev;
    const sibs = parent ? parent.children : rule.articles;
    const before = sibs.filter((s) => keyCompare(s.key, c.cur.key) < 0);
    if (before.length) return { idx: lastPara(before[before.length - 1]) };
    if (parent) return { idx: parent.paras[parent.paras.length - 1] };
    // 첫 조가 빠졌으면 남은 첫 조 바로 앞에
    const first = sibs[0] && sibs[0].paras[0];
    return first > 0 ? { idx: first - 1, model: paras[first].p } : null;
  }
}

export const isDraft = (o) => Number(o.tagStyle) === 2;
// 결재 전이라 날을 모를 때 연혁에 쓰는 날짜: 이번 달 00일
function draftDate() { const d = new Date(); return [String(d.getFullYear()), String(d.getMonth() + 1), '00']; }

/** 결재용: 바뀐 글(개정은 바뀐 낱말, 신설은 문단 전체)을 파랗게 칠한다 */
function paintChanges(doc, paras, changes) {
  const whole = (i) => colorRanges(doc, paras[i].p, [[0, Infinity]], BLUE);
  for (const c of changes) {
    if (c.kind === '신설' || c.kind === '본조신설') {
      for (let i = c.rev.paras[0]; i <= lastPara(c.rev); i++) if (paras[i]) whole(i);
    } else if (c.kind === '삭제' && c.rev) {
      whole(c.rev.paras[0]);
    } else if (c.kind === '개정') {
      const d = tokenDiff(dispText(c.cur), dispText(c.rev));
      paint(c.rev.paras, d, afterLabel(c.rev));
    } else if (c.kind === '제목개정' && c.rev.title) {
      const d = tokenDiff(c.cur.title || '', c.rev.title);
      const t = paras[c.rev.paras[0]].text;
      paint([c.rev.paras[0]], d, Math.max(0, t.indexOf(c.rev.label)) + c.rev.label.length, { whole: false });
    }
  }

  // 바뀐 어구를 문단 글에서 찾아 칠한다(지운 글은 표시하지 않음 — 신구대비표에만 나온다).
  // 바뀐 덩어리마다 앞뒤 같은 글자를 떼고 칠하고, 항 글의 30%를 넘게 바뀌었으면 항 전체를 칠한다.
  function paint(pidx, ops, start, { whole = true } = {}) {
    // 개정안 쪽 낱말 위치
    const loc = [];
    let k = 0; let pos = start;
    ops.forEach((op, i) => {
      if (op.op === '-' || !isWord(op.t)) return;
      let at = -1;
      while (k < pidx.length) { at = paras[pidx[k]].text.indexOf(op.t, pos); if (at >= 0) break; k++; pos = 0; }
      if (at < 0) { k = pidx.length; return; }
      loc[i] = { k, at, end: at + op.t.length };
      pos = at + op.t.length;
    });
    const found = loc.filter(Boolean);
    if (!found.length) return;
    const ranges = new Map();
    const add = (kk, a, b) => { if (!ranges.has(kk)) ranges.set(kk, []); ranges.get(kk).push([a, b]); };
    let changed = 0;
    for (let i = 0; i < ops.length;) {
      if (ops[i].op === '=') { i++; continue; }
      let j = i;
      while (j < ops.length && (ops[j].op !== '=' || (!isWord(ops[j].t) && j + 1 < ops.length && ops[j + 1].op !== '='))) j++;
      const part = ops.slice(i, j).map((op, n) => ({ ...op, i: i + n }));
      i = j;
      const newSide = part.filter((op) => op.op !== '-');
      const oldStr = part.filter((op) => op.op !== '+').map((op) => op.t).join('');
      const newStr = newSide.map((op) => op.t).join('');
      // newStr 글자 → 문단 위치
      const map = []; let kk = null; let last = null;
      for (const op of newSide) {
        const l = loc[op.i];
        if (l) { if (kk === null) kk = l.k; if (l.k !== kk) { kk = -1; break; } for (let c = 0; c < op.t.length; c++) map.push(l.at + c); last = l.end; } else for (let c = 0; c < op.t.length; c++) map.push(last ?? -1);
      }
      if (kk === null || kk < 0 || map.length !== newStr.length) continue;
      let p = 0; while (p < oldStr.length && p < newStr.length && oldStr[p] === newStr[p]) p++;
      let q = 0; while (q < oldStr.length - p && q < newStr.length - p && oldStr[oldStr.length - 1 - q] === newStr[newStr.length - 1 - q]) q++;
      while (p < newStr.length - q && /\s/.test(newStr[p])) p++;
      while (newStr.length - q > p && /\s/.test(newStr[newStr.length - q - 1])) q++;
      if (p >= newStr.length - q) continue; // 지우기만 함
      const t = paras[pidx[kk]].text;
      const [a, b] = snap(t, map[p], map[newStr.length - q - 1] + 1);
      if (a < 0 || b <= a) continue;
      add(kk, a, b);
      changed += t.slice(a, b).replace(/\s/g, '').length;
    }
    const total = found.reduce((n, l) => n + (l.end - l.at), 0);
    if (whole && changed > total * 0.3) {
      ranges.clear();
      for (const l of found) {
        const r = ranges.get(l.k);
        if (r) r[0][1] = l.end; else ranges.set(l.k, [[l.at, l.end]]);
      }
    }
    for (const [k2, list] of ranges) colorRanges(doc, paras[pidx[k2]].p, list, BLUE);
  }
  // 항목 번호·조 제목 뒤부터 찾는다
  function afterLabel(n) {
    const t = paras[n.paras[0]].text;
    let at = t.indexOf(n.label);
    if (at < 0) return 0;
    at += n.label.length;
    if (n.level === 'jo' && n.title) { const e = t.indexOf(n.title, at); if (e >= 0) at = e + n.title.length; }
    return at;
  }
}

const short = (t) => (stripTags(t).trim().slice(0, 18) + (t.length > 18 ? '…' : ''));

// 칠할 범위를 낱말 경계로 넓힌다: "별지서식 제1"(낱말 중간) → "(별지서식 제1호)", 끝의 조사는 뺀다
const OPEN = '(［[「『<{‘“\'"';
const CLOSE = ')］]」』>}’”\'"';
const JOSA = /(으로|에서|에게|부터|까지|을|를|이|가|은|는|에|의|로|와|과|도|만)$/;
export function snap(t, a, b) {
  const a0 = a; const b0 = b;
  while (a > 0 && !/\s/.test(t[a - 1]) && !OPEN.includes(t[a - 1]) && !CLOSE.includes(t[a - 1])) a--;
  while (b < t.length && !/\s/.test(t[b]) && !CLOSE.includes(t[b]) && !OPEN.includes(t[b])) b++;
  if (b > b0) { const m = JOSA.exec(t.slice(b0, b)); if (m && b - m[0].length >= b0) b -= m[0].length; }
  if (t[a - 1] === '(' && t[b] === ')' && !t.slice(a, b).includes(')')) { a--; b++; }
  return [Math.min(a, a0), Math.max(b, b0)];
}

/** 기존 연혁 줄 모양을 따라 새 줄을 만든다: "개정 2020. 7. 24" → "개정 2025. 12. 11" */
export function historyLine(sample, date) {
  const m = /(\d{4})(\s*[.\-/]\s*)(\d{1,2})(\s*[.\-/]\s*)(\d{1,2})(\s*\.?)/.exec(sample);
  const d = Array.isArray(date) ? date : fmtDate(date).match(/\d+/g);
  let out = sample;
  if (m) {
    const pad = (n, s) => (s.length === 2 && s[0] === '0' ? String(n).padStart(2, '0') : String(n));
    out = sample.replace(m[0], `${d[0]}${m[2]}${pad(d[1], m[3])}${m[4]}${pad(d[2], m[5])}${m[6]}`);
  }
  return out.replace(/(제|전부\s*개|일부\s*개|전문\s*개|부분\s*개|전면\s*개)(\s*)정/, '개$2정').replace(/^(\s*[ㆍ·(\[]?\s*)(폐\s*지|시\s*행)/, '$1개정');
}

// ---------------------------------------------------------------- 글자 단위 비교(화면 미리보기용)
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
  return cleanupSemantic(out);
}

/**
 * 글자 단위 비교는 우연히 같은 글자 하나(예: "수의견적"과 "목의"의 '의')까지 맞춰
 * 바뀐 글 사이에 낱글자가 섬처럼 남는다. 양옆 바뀐 글보다 짧은 같은 글은 바뀐 글에 합친다
 * (diff-match-patch의 semantic cleanup과 같은 생각).
 */
function cleanupSemantic(ops) {
  const blocks = [];
  for (const o of ops) {
    const l = blocks[blocks.length - 1];
    if (o.op === '=') blocks.push({ eq: o.text });
    else if (l && l.eq === undefined) l[o.op === '-' ? 'del' : 'ins'] += o.text;
    else blocks.push(o.op === '-' ? { del: o.text, ins: '' } : { del: '', ins: o.text });
  }
  const size = (b) => Math.max([...b.del].length, [...b.ins].length);
  for (let k = 1; k < blocks.length - 1; k++) {
    const [p, e, q] = [blocks[k - 1], blocks[k], blocks[k + 1]];
    if (e.eq === undefined || p.eq !== undefined || q.eq !== undefined) continue;
    if ([...e.eq].length > Math.min(size(p), size(q))) continue;
    blocks.splice(k - 1, 3, { del: p.del + e.eq + q.del, ins: p.ins + e.eq + q.ins });
    k = Math.max(0, k - 3);
  }
  // 합친 뒤 지운 글과 넣은 글의 앞뒤가 같으면 그만큼은 같은 글로 되돌린다
  const out = [];
  const push = (op, t) => { if (!t) return; const l = out[out.length - 1]; if (l && l.op === op) l.text += t; else out.push({ op, text: t }); };
  for (const b of blocks) {
    if (b.eq !== undefined) { push('=', b.eq); continue; }
    const d = [...b.del]; const i = [...b.ins];
    let h = 0; while (h < d.length && h < i.length && d[h] === i[h]) h++;
    let t = 0; while (t < d.length - h && t < i.length - h && d[d.length - 1 - t] === i[i.length - 1 - t]) t++;
    push('=', d.slice(0, h).join(''));
    push('-', d.slice(h, d.length - t).join(''));
    push('+', i.slice(h, i.length - t).join(''));
    push('=', d.slice(d.length - t).join(''));
  }
  return out;
}

// ---------------------------------------------------------------- 2. 신구조문대비표
// 기존 결재 문서(DLMS 출력)의 모양을 따른다.
//  - 3열(조문 | 변경 전 | 변경 후), 조문 칸은 같은 조끼리 합침, 항목(조·항·호·목) 하나가 표의 한 줄
//  - 바뀐 낱말에 밑줄(띄어쓰기 단위), 제목이 바뀌면 괄호까지 밑줄
//  - 개정안 열의 바뀌지 않은 글자는 한글·전각 '－', 반각 '-', 띄어쓰기·마침표는 그대로
//  - 안 바뀐 항목은 "1.~3. (생 략)" / "1.~3. (현행과 같음)"
//  - 신설은 "<신  설>"/"<본조신설>", 새 글에는 밑줄을 긋지 않는다
//  - 개정 태그(<개정 …>, (신설2016.7.11.) 등)는 양쪽 모두 빼고, 태그만 붙은 항목은 바뀐 것으로 보지 않는다
//  - 삭제는 현행 칸의 지운 글에 밑줄, 개정안 칸에 "<삭  제>"

/** 개정안 열의 바뀌지 않은 글자를 줄표로 */
export function hyphen(s) {
  return [...s].map((ch) => (ch === '.' || /\s/.test(ch) ? ch : /[\x21-\x7e]/.test(ch) ? '-' : '－')).join('');
}

/**
 * 신구대비표용 낱말 비교. 반환: [{op:'='|'-'|'+', t}] (낱말·띄어쓰기 단위)
 * 앞뒤 같은 부분을 떼고 비교하며, 끼워 넣기·지우기만 있는 곳은 앞뒤 낱말까지 바뀐 것으로 본다
 * (현행 열에도 밑줄이 있어야 어디가 바뀌었는지 보이므로).
 */
export function tokenDiff(a, b) {
  const x = tokenize(a); const y = tokenize(b);
  let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0; while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  const xm = x.slice(p, x.length - s); const ym = y.slice(p, y.length - s);
  const n = xm.length; const m = ym.length;
  const ops = x.slice(0, p).map((t) => ({ op: '=', t }));
  if (n * m > 4e6) {
    ops.push(...xm.map((t) => ({ op: '-', t })), ...ym.map((t) => ({ op: '+', t })));
  } else {
    // 낱말이 맞는 쪽을 앞세우고, 띄어쓰기는 같은 낱말 옆에 있는 것끼리 맞춘다
    const w = (i, j) => {
      if (isWord(xm[i])) return 4;
      return 1 + (i > 0 && j > 0 && xm[i - 1] === ym[j - 1] ? 1 : 0) + (i + 1 < n && j + 1 < m && xm[i + 1] === ym[j + 1] ? 1 : 0);
    };
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i][j] = xm[i] === ym[j] ? Math.max(L[i + 1][j + 1] + w(i, j), L[i + 1][j], L[i][j + 1]) : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    let i = 0; let j = 0;
    while (i < n && j < m) {
      if (xm[i] === ym[j] && L[i][j] === L[i + 1][j + 1] + w(i, j)) { ops.push({ op: '=', t: xm[i] }); i++; j++; } else if (L[i][j + 1] >= L[i + 1][j]) ops.push({ op: '+', t: ym[j++] }); else ops.push({ op: '-', t: xm[i++] });
    }
    while (i < n) ops.push({ op: '-', t: xm[i++] });
    while (j < m) ops.push({ op: '+', t: ym[j++] });
  }
  ops.push(...x.slice(x.length - s).map((t) => ({ op: '=', t })));
  return widen(ops);
}

const isWord = (t) => /\S/.test(t);
function widen(ops) {
  const conv = new Set();
  for (let k = 0; k < ops.length;) {
    if (ops[k].op === '=') { k++; continue; }
    let e = k; while (e < ops.length && ops[e].op !== '=') e++;
    const hunk = ops.slice(k, e);
    const del = hunk.some((o) => o.op === '-' && isWord(o.t));
    const ins = hunk.some((o) => o.op === '+' && isWord(o.t));
    if (del !== ins) {
      for (let i = k - 1; i >= 0 && ops[i].op === '='; i--) { conv.add(i); if (isWord(ops[i].t)) break; }
      for (let i = e; i < ops.length && ops[i].op === '='; i++) { conv.add(i); if (isWord(ops[i].t)) break; }
    }
    k = e;
  }
  const out = [];
  ops.forEach((o, i) => { if (conv.has(i)) out.push({ op: '-', t: o.t }, { op: '+', t: o.t }); else out.push(o); });
  return out;
}

/** tokenDiff 결과에서 한쪽 열의 글자 run을 만든다 */
function sideRuns(ops, side, makeHyphen) {
  const out = [];
  for (const o of ops) {
    if (o.op !== '=' && o.op !== side) continue;
    const style = o.op === '=' ? undefined : 'u';
    const text = o.op === '=' && side === '+' && makeHyphen ? hyphen(o.t) : o.t;
    const l = out[out.length - 1];
    if (l && l.style === style) l.text += text; else out.push({ text, style });
  }
  return out;
}

const sp = (s) => s.replace(/[\s 　]+/g, ' ').trim();
// 대비표에 보이는 글: 개정 태그는 모두 뺀다(태그만 붙은 것은 대비표에 나오지 않음)
const dispText = (n) => sp(stripTags(ownText(n)));
const OMIT_L = '(생 략)';
const OMIT_R = '(현행과 같음)';

/**
 * 반환: [{left:[para], right:[para]}] — 표의 한 줄씩. para = {runs:[{text, style}]}
 */
export function comparisonRows(cur, rev, changes, options) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const touch = new Set();
  const kindsOf = new Map();
  for (const c of changes) {
    for (const n of [c.cur, c.rev]) {
      if (!n) continue;
      if (!kindsOf.has(n)) kindsOf.set(n, new Set());
      kindsOf.get(n).add(c.kind);
      for (let x = n; x; x = x.parent) touch.add(x);
    }
  }
  const joKeys = [...new Set(changes.map((c) => top(c.cur || c.rev).key))].sort(keyCompare);
  const curJo = new Map(cur.articles.map((a) => [a.key, a]));
  const revJo = new Map(rev.articles.map((a) => [a.key, a]));
  const rows = [];
  let jo = null; // 지금 쓰는 조(조문 칸)
  const row = (left, right) => rows.push({ jo, left: left.map(P), right: right.map(P) });
  for (const k of joKeys) {
    const a = curJo.get(k); const b = revJo.get(k);
    const n = b && !b.deleted ? b : a;
    jo = { key: k, label: n.label, title: n.title ?? a?.title ?? null };
    pair(a, b);
  }
  return rows;

  function pair(a, b) {
    if (!a || (a.deleted && b && !b.deleted)) { row([[{ text: b.level === 'jo' ? '<본조신설>' : '<신  설>' }]], plainLines(b)); return; }
    if (!b || (b.deleted && !a.deleted)) { row(plainLines(a, 'u'), [[{ text: '<삭  제>' }]]); return; }
    const kinds = new Set([...(kindsOf.get(a) || []), ...(kindsOf.get(b) || [])]);
    const head = (n) => {
      if (n.level !== 'jo') return [{ text: n.label }];
      const t = n.title === null ? '' : `(${n.title})`;
      return kinds.has('제목개정') && t ? [{ text: n.label }, { text: t, style: 'u' }] : [{ text: n.label + t }];
    };
    const [lb, rb] = body(a, b, kinds);
    const isJo = a.level === 'jo';
    const inline = isJo && !lb && inlineFirst(a) && inlineFirst(b);
    let skip = null;
    if (inline) {
      const x = a.children[0]; const y = b.children[0];
      const [cl, cr] = body(x, y, new Set([...(kindsOf.get(x) || []), ...(kindsOf.get(y) || [])]));
      const gap = cl && cl.omit ? '  ' : ' ';
      row([[...head(a), { text: ` ${x.label}` }, ...(cl ? [{ text: gap }, ...cl] : [])]],
        [[...head(b), { text: ` ${y.label}` }, ...(cr ? [{ text: gap }, ...cr] : [])]]);
      children(x, y);
      skip = x.key;
    } else {
      const gap = lb && lb.omit && isJo ? '  ' : ' ';
      row([[...head(a), ...(lb ? [{ text: gap }, ...lb] : [])]], [[...head(b), ...(rb ? [{ text: gap }, ...rb] : [])]]);
    }
    children(a, b, skip);
  }

  // 항목 자체의 글: 바뀌었으면 밑줄 비교, 아니면 (생 략)/(현행과 같음), 글이 없으면 null
  function body(a, b, kinds) {
    const L = dispText(a);
    const R = dispText(b);
    if (!L && !R) return [null, null];
    if (kinds.has('개정') && L !== R) {
      const d = tokenDiff(L, R);
      return [sideRuns(d, '-'), sideRuns(d, '+', o.makeHyphen)];
    }
    const l = [{ text: OMIT_L }]; const r = [{ text: OMIT_R }];
    l.omit = true; r.omit = true;
    return [l, r];
  }

  function children(a, b, skip) {
    const am = new Map(a.children.map((x) => [x.key, x]));
    const bm = new Map(b.children.map((x) => [x.key, x]));
    const keys = [...new Set([...am.keys(), ...bm.keys()])].filter((k) => k !== skip).sort(keyCompare);
    let same = [];
    const flush = () => {
      if (!same.length) return;
      const lab = same.length === 1 ? same[0].label : `${same[0].label}~${same[same.length - 1].label}`;
      row([[{ text: `${lab} ${OMIT_L}` }]], [[{ text: `${lab} ${OMIT_R}` }]]);
      same = [];
    };
    for (const k of keys) {
      const x = am.get(k); const y = bm.get(k);
      if (x && y && !touch.has(x) && !touch.has(y)) { same.push(x); continue; }
      if (x && !y && x.deleted) continue;
      flush();
      pair(x, y);
    }
    flush();
  }
}

// 조 줄에 첫 항이 붙어 있는가(제3조(목적) ① …)
const inlineFirst = (n) => n.children[0] && n.children[0].level === 'hang' && n.children[0].paras[0] === n.paras[0];

// 신설·삭제 항목의 글(문단마다 한 줄, 조 줄에 붙은 첫 항은 합친다)
function plainLines(n, style) {
  const lines = fullLines(n).map((l) => l.text);
  if (n.level === 'jo' && !cmpText(n) && inlineFirst(n) && lines.length > 1) lines.splice(0, 2, `${lines[0]} ${lines[1]}`);
  return lines.map((t) => [{ text: t, style }]);
}

const P = (runs) => ({ runs: runs.filter((r) => r.text !== '') });
const top = (n) => { let x = n; while (x.parent) x = x.parent; return x; };

export const COMPARE_STYLE = {
  font: '맑은 고딕', size: 1200, // 표 글자
  width: 47827, widths: [6800, 20514, 20513], headHeight: 1482, // 조문 | 변경 전 | 변경 후
  heads: ['조문', '변경 전', '변경 후'],
  indent: [-1888, -1890], // 내어쓰기(변경 전, 변경 후)
  margin: { left: 5669, right: 5669, top: 4251, bottom: 4251, header: 4251, footer: 4251 },
};

/**
 * 신구조문 대비표 표 블록: 조문 | 변경 전 | 변경 후.
 * 조문 칸은 같은 조의 줄을 세로로 합치고, 표는 글자처럼 취급하지 않아 쪽이 넘어가면 셀 단위로 나뉜다.
 */
export function comparisonTable(rows) {
  const S = COMPARE_STYLE;
  const headCell = (t) => ({ font: S.font, size: S.size, height: S.headHeight, valign: 'CENTER', paras: [{ runs: [{ text: t, bold: true }], align: 'CENTER' }] });
  const cell = (paras, indent) => ({ font: S.font, size: S.size, paras: paras.map((p) => ({ ...p, align: 'JUSTIFY', indent })) });
  const body = [];
  rows.forEach((r, i) => {
    const cells = [cell(r.left, S.indent[0]), cell(r.right, S.indent[1])];
    const key = r.jo && r.jo.key;
    if (!i || !r.jo || !rows[i - 1].jo || rows[i - 1].jo.key !== key) {
      let n = 1; while (r.jo && rows[i + n] && rows[i + n].jo && rows[i + n].jo.key === key) n++;
      const lines = r.jo ? [r.jo.label, ...(r.jo.title ? [`(${r.jo.title})`] : [])] : [''];
      cells.unshift({ font: S.font, size: S.size, valign: 'CENTER', rowSpan: n, paras: lines.map((t) => ({ runs: [{ text: t }], align: 'CENTER' })) });
    }
    body.push(cells);
  });
  return { type: 'table', asChar: false, width: S.width, widths: S.widths, header: 1, rows: [S.heads.map(headCell), ...body] };
}

export const sectionHead = (text) => ({ type: 'p', runs: [{ text, bold: true }], size: 1500, font: '휴먼명조' });

export function comparisonBlocks(title, rows) {
  return [sectionHead('□ 신 ․ 구조문 대비표'), comparisonTable(rows)];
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
      const [a, b] = [norm(c.cur.title || ''), norm(c.rev.title || '')];
      out.push({ kind: 'line', text: `${c.rev.label}의 제목 ${clauses((a && amendmentPlan(a, b)) || [{ A: a, B: b }])}` });
      continue;
    }
    // 개정
    const n = c.rev;
    const part = n.children.length ? (n.children[0].level === 'mok' ? ' 각 목 외의 부분' : n.children[0].level === 'ho' ? ' 각 호 외의 부분' : '') : '';
    const hs = hunks(c.diff);
    const oldT = cmpText(c.cur); const newT = cmpText(n);
    // 현행 글의 대부분을 갈아엎은 경우에만 전체를 다시 쓴다("직원"→"임직원" 같은 한 낱말은 "… 중"으로)
    const oldChanged = hs.reduce((s, h) => s + h.before.length, 0);
    const plan = hs.length > 3 || !oldT || oldChanged > oldT.length * 0.6 ? null : amendmentPlan(oldT, newT);
    if (!plan) {
      const where = `${loc}${part}`;
      out.push({ kind: 'line', text: `${where}${eulReul(where)} 다음과 같이 한다.` });
      out.push({ kind: 'body', text: `${INDENT[n.level]}${n.level === 'jo' ? `${n.label}${n.title !== null ? `(${n.title})` : ''}` : n.label} ${newT}` });
    } else {
      out.push({ kind: 'line', text: `${loc}${part} 중 ${clauses(plan)}` });
    }
  }
  // 부칙: 개정안에 새로 생긴 부칙을 쓰고, 없으면 시행일 문장을 만든다
  out.push({ kind: 'addenda-title', text: '부      칙' });
  const fresh = freshAddenda(cur, rev);
  const body = fresh.length ? ownLines(fresh[fresh.length - 1]).slice(1) : addendaBody(cur, rev, o);
  for (const t of body) out.push({ kind: 'addenda', text: stripTags(t).trim() });
  return out;
}

// ---------------------------------------------------------------- 부칙
/** 부칙 블록에서 부칙 글만(뒤에 이어진 표나 꺾쇠 없는 "별표 1" 제목부터는 부칙이 아님) */
function ownLines(b) {
  const end = b.lines.findIndex((t, i) => i > 0 && (!t || (/^(별\s*표|별\s*지|별\s*첨|서\s*식|붙\s*임)(\s|제|\d|$)/.test(t) && !/다\.?$/.test(t))));
  return end < 0 ? b.lines : b.lines.slice(0, end);
}

/**
 * 개정안에 새로 생긴 부칙. 제목(날짜 포함)으로 견주고, 제목이 모두 "부칙"뿐이면 개수가 늘었을 때 내용으로 가려낸다.
 * 날짜가 "00일"인 부칙은 결재 전 부칙이므로 언제나 새 부칙으로 본다.
 */
export function freshAddenda(cur, rev) {
  const title = (b) => b.title.replace(/\s+/g, '');
  const titles = new Set(cur.addenda.map(title));
  const byTitle = rev.addenda.filter((b) => !titles.has(title(b)) || /\d{4}\.\d{1,2}\.00(?!\d)/.test(title(b)));
  if (byTitle.length || rev.addenda.length <= cur.addenda.length) return byTitle;
  const full = (b) => ownLines(b).join('').replace(/\s+/g, '');
  const old = cur.addenda.map(full);
  return rev.addenda.filter((b) => { const i = old.indexOf(full(b)); if (i >= 0) old.splice(i, 1); return i < 0; });
}

/** 새 부칙의 본문. 직전 부칙의 말투("이 지침은 원장의 승인을 얻은 날로부터 …")를 따르고, 시행일을 주면 그 날로 쓴다. */
function addendaBody(cur, rev, o) {
  const all = rev.addenda.length ? rev.addenda : cur.addenda;
  const [prev, last] = [all[all.length - 2], all[all.length - 1]].map((b) => (b ? ownLines(b).slice(1) : []));
  const m = /^(.*?)(이\s*[가-힣]+[은는])\s+(.*?시행한다)/.exec(last[0] || '');
  const subject = m ? m[2] : `이 ${o.docKind}${jong(o.docKind) ? '은' : '는'}`;
  const when = o.enforceDate ? `${fmtKoreanDate(o.enforceDate)}부터 시행한다.`
    : m && !/\d{4}\s*[년.\-/]/.test(m[3]) ? `${m[3]}.` : '공포한 날부터 시행한다.';
  // 경과조치 따위는 앞선 두 부칙에 똑같이 되풀이된 상투 문구일 때만 이어 쓴다(그 개정에만 맞는 내용일 수 있으므로)
  const rest = last.slice(1);
  const same = rest.length && rest.join('\n') === prev.slice(1).join('\n') && !/\d{4}\s*[년.\-/]/.test(rest.join());
  const head = m && (same || last.length === 1) ? m[1] : '';
  return [`${head}${subject} ${when}`, ...(same ? rest : [])];
}

/** 새 부칙(제목 + 본문). 제목은 직전 부칙 제목의 모양을 따르고, 규정 번호는 알 수 없으므로 뺀다. */
function newAddenda(cur, rev, o, date) {
  const all = rev.addenda.length ? rev.addenda : cur.addenda;
  const title = all.length ? historyLine(all[all.length - 1].title.replace(/제\s*\d+\s*호\s*,?\s*/, ''), date) : '부      칙';
  return [title, ...addendaBody(cur, rev, o)];
}

/**
 * 현행 글을 개정안 글로 바꾸는 "“A”를 “B”로" 목록. 반환: [{A, B, all}] (B가 ''이면 삭제, all이면 A가 여러 번 나오고 모두 바뀜)
 * A는 현행 글에서 바뀌는 곳만 가리켜야 한다. 안 바뀌는 곳에도 같은 글이 있으면 앞뒤 낱말을 붙여 하나로 좁힌다.
 * 글 전체를 인용해야 할 만큼 넓어지면 null.
 */
export function amendmentPlan(oldT, newT) {
  // 바뀐 자리: 현행 [s, e) → 개정안 [ns, ne). 자리 사이의 글은 양쪽이 똑같다.
  const E = [];
  let at = null; let o = 0; let n = 0;
  for (const d of wordDiff(oldT, newT)) {
    if (d.op === '=') { if (isWord(d.text)) at = null; o += d.text.length; n += d.text.length; continue; }
    if (!at) E.push(at = { s: o, e: o, ns: n, ne: n });
    if (d.op === '-') o += d.text.length; else n += d.text.length;
    at.e = o; at.ne = n;
  }
  const A = (x) => oldT.slice(x.s, x.e).trim();
  const B = (x) => newT.slice(x.ns, x.ne).trim();
  const vague = (x) => !A(x) || countOf(oldT, A(x)) !== E.filter((y) => A(y) === A(x) && B(y) === B(x)).length;
  for (let k = E.findIndex(vague); k >= 0; k = E.findIndex(vague)) if (!grow(k)) return null;
  if (E.some((x) => A(x) === oldT.trim())) return null;
  const out = new Map();
  for (const x of E) out.set(`${A(x)}\n${B(x)}`, { A: A(x), B: B(x), all: countOf(oldT, A(x)) > 1 });
  return [...out.values()];

  // 앞 낱말(없으면 뒤 낱말)을 붙인다. 붙일 낱말이 없으면 이웃한 바뀐 자리와 합친다.
  function grow(k) {
    const x = E[k]; const prev = E[k - 1]; const next = E[k + 1];
    const l = /\S+\s*$/.exec(oldT.slice(prev ? prev.e : 0, x.s));
    if (l) { x.s -= l[0].length; x.ns -= l[0].length; return true; }
    const r = /^\s*\S+/.exec(oldT.slice(x.e, next ? next.s : oldT.length));
    if (r) { x.e += r[0].length; x.ne += r[0].length; return true; }
    if (prev) { prev.e = x.e; prev.ne = x.ne; E.splice(k, 1); return true; }
    if (next) { x.e = next.e; x.ne = next.ne; E.splice(k + 1, 1); return true; }
    return false;
  }
}

/** “A”를 “B”로 하고, “C”를 삭제한다. */
function clauses(plan) {
  return plan.map((p, i) => {
    const last = i === plan.length - 1;
    const each = p.all ? '각각 ' : '';
    if (!p.B) return `${q(p.A)}${eulReul(p.A)} ${each}삭제${last ? '한다.' : '하고,'}`;
    return `${q(p.A)}${eulReul(p.A)} ${each}${q(p.B)}${ro(p.B)} ${last ? '한다.' : '하고,'}`;
  }).join(' ');
}
// 겹쳐 나오는 것까지 센다
function countOf(s, w) { let c = 0; for (let i = s.indexOf(w); i >= 0; i = s.indexOf(w, i + 1)) c++; return c; }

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

// ---------------------------------------------------------------- 5. 결재 문서(개정이유 + 요약 + 대비표 + 붙임)
const MYEONGJO = '휴먼명조';

/** 개정이유 글을 "  ㅇ …" / "    - …" 줄로 */
export function reasonLines(reason) {
  const lines = String(reason || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return ['  ㅇ '];
  return lines.map((l) => (/^[-–·ㆍ]/.test(l) ? `    - ${l.replace(/^[-–·ㆍ]\s*/, '')}` : `  ㅇ ${l.replace(/^[○ㅇ◦•o]\s*/, '')}`));
}

/** 개정 주요내용 요약 표의 줄: 구분(신설·개정·삭제)마다 조 목록 */
export function summaryRows(changes) {
  const byJo = new Map();
  for (const c of changes) {
    const j = top(c.rev || c.cur);
    if (!byJo.has(j.key)) byJo.set(j.key, { jo: j, cur: c.cur ? top(c.cur) : null, kinds: [] });
    byJo.get(j.key).kinds.push(c);
  }
  const groups = { 신설: [], 개정: [], 삭제: [] };
  for (const v of [...byJo.values()].sort((x, y) => keyCompare(x.jo.key, y.jo.key))) {
    const ks = v.kinds;
    const head = `${v.jo.label}${(v.jo.title ?? v.cur?.title) ? `(${v.jo.title ?? v.cur.title})` : ''}`;
    if (ks.some((c) => c.kind === '본조신설')) { groups.신설.push(`◦ ${head} 신설`); continue; }
    if (ks.every((c) => c.kind === '삭제') && ks.some((c) => c.level === 'jo')) { groups.삭제.push(`◦ ${head} 삭제`); continue; }
    const what = [];
    if (ks.some((c) => c.kind === '제목개정')) what.push('제목 변경');
    for (const c of ks) {
      if (c.kind === '제목개정') continue;
      const where = c.level === 'jo' ? '본문' : location(c.rev || c.cur).replace(v.jo.label, '');
      what.push(`${where} ${c.kind}`);
    }
    groups.개정.push(`◦ ${head} 개정`, ...[...new Set(what)].map((w) => `  - ${w}`));
  }
  return Object.entries(groups).filter(([, l]) => l.length).map(([k, lines]) => ({ kind: k, lines }));
}

/** 결재 문서 블록. rows: comparisonRows 결과 */
export function approvalBlocks({ title, reason, changes, rows }) {
  const S = COMPARE_STYLE;
  const body = (text, indent) => ({ type: 'p', runs: [{ text }], size: 1400, font: MYEONGJO, indent });
  const blank = { type: 'p', runs: [{ text: '' }], size: 800 };
  const gothic = (paras, extra = {}) => ({ font: S.font, size: S.size, valign: 'CENTER', paras, ...extra });
  return [
    { type: 'table', width: 47341, widths: [1], rows: [[{ font: 'HY견고딕', size: 1900, height: 3195, valign: 'CENTER', paras: [{ runs: [{ text: `${title} 일부개정(안)` }], align: 'CENTER' }] }]] },
    blank,
    sectionHead('□ 개정이유'),
    ...reasonLines(reason).map((l) => body(l, l.startsWith('    -') ? -2600 : -1800)),
    blank,
    sectionHead('□ 개정 주요내용 요약'),
    {
      type: 'table', asChar: false, width: 49488, widths: [11240, 38248], header: 1,
      rows: [
        [gothic([{ runs: [{ text: '구 분', bold: true }], align: 'CENTER' }], { fill: '#E0E5FA', height: 2331 }), gothic([{ runs: [{ text: '내 용', bold: true }], align: 'CENTER' }], { fill: '#E0E5FA', height: 2331 })],
        ...summaryRows(changes).map((g) => [
          gothic([{ runs: [{ text: `조문 ${g.kind}`, bold: true }], align: 'CENTER' }]),
          gothic(g.lines.map((l) => ({ runs: [{ text: l }], align: 'JUSTIFY', indent: l.startsWith('◦') ? -1514 : -2503 }))),
        ]),
      ],
    },
    blank,
    sectionHead('□ 신 ․ 구조문 대비표'),
    comparisonTable(rows),
    blank,
    sectionHead(`□ 붙임 : ${title} 일부개정(안) 전문 1부. 끝.`),
  ];
}

export { location, paraText, tokenize, wordDiff };
