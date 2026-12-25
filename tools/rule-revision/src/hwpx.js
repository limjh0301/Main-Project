// HWPX 문서 열기·읽기·고치기·새로 만들기
import { readZip, writeZip } from './zip.js';
import { parseXml, serialize, el, text, attr, setAttr, kids, kid, walk, clone } from './xml.js';
import { SKELETON } from './skeleton.js';

const dec = new TextDecoder('utf-8');

export class HwpBinaryError extends Error {
  constructor() {
    super('HWP(한글 97~2022 바이너리) 파일입니다. 한글에서 [다른 이름으로 저장] → 파일 형식 "한글 표준 문서(*.hwpx)"로 저장한 뒤 올려 주세요.');
    this.code = 'HWP_BINARY';
  }
}

export function sniff(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'hwp';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'zip';
  return 'unknown';
}

let idSeq = Date.now() % 1000000000;
const newId = () => String(++idSeq);

export class HwpxDoc {
  constructor(entries) {
    this.entries = entries; // [{name, data}]
    this.parts = new Map(); // name -> parsed xml (수정 대상만)
    const hpf = this.text('Contents/content.hpf');
    const hpfXml = parseXml(hpf);
    const items = new Map();
    let spine = [];
    for (const n of walk(hpfXml)) {
      if (n.type !== 'el') continue;
      if (n.name.endsWith(':item')) items.set(attr(n, 'id'), attr(n, 'href'));
      if (n.name.endsWith(':itemref')) spine.push(attr(n, 'idref'));
    }
    this.sectionNames = spine.map((id) => items.get(id)).filter((h) => h && /section\d+\.xml$/.test(h));
    if (!this.sectionNames.length) throw new Error('HWPX 본문(section)을 찾지 못했습니다.');
    this.headerName = [...items.values()].find((h) => /header\.xml$/.test(h)) || 'Contents/header.xml';
  }

  static async open(bytes) {
    const kind = sniff(bytes);
    if (kind === 'hwp') throw new HwpBinaryError();
    if (kind !== 'zip') throw new Error('한글 문서(HWPX)가 아닙니다.');
    const entries = await readZip(bytes);
    if (!entries.find((e) => e.name === 'Contents/content.hpf')) throw new Error('HWPX 패키지 구조가 아닙니다(content.hpf 없음).');
    return new HwpxDoc(entries);
  }

  static blank() {
    return new HwpxDoc(Object.entries(SKELETON).map(([name, data]) => ({ name, data: new TextEncoder().encode(data) })));
  }

  text(name) {
    const e = this.entries.find((x) => x.name === name);
    if (!e) throw new Error(`HWPX에 ${name}이(가) 없습니다.`);
    return typeof e.data === 'string' ? e.data : dec.decode(e.data);
  }

  xml(name) {
    if (!this.parts.has(name)) this.parts.set(name, parseXml(this.text(name)));
    return this.parts.get(name);
  }

  get header() { return this.xml(this.headerName); }
  sectionRoot(name) { return kid(this.xml(name), 'hs:sec'); }

  /** 본문 최상위 문단 목록: [{p, section, text, hasTable, tableText}] */
  paragraphs() {
    const out = [];
    for (const s of this.sectionNames) {
      for (const p of kids(this.sectionRoot(s), 'hp:p')) out.push(describe(p, s));
    }
    return out;
  }

  // ---------------------------------------------------------------- 머리(header) 속성
  _append(listTag, itemTag, node) {
    const list = findDeep(this.header, listTag);
    const items = kids(list, itemTag);
    const id = items.reduce((m, n) => Math.max(m, Number(attr(n, 'id'))), -1) + 1;
    setAttr(node, 'id', id);
    list.children.push(node);
    setAttr(list, 'itemCnt', items.length + 1);
    return String(id);
  }

  /** 기존 글자 모양을 복제해 색/밑줄/굵기/크기를 바꾼 새 charPr id를 돌려준다(같은 요청은 재사용) */
  charPr(baseId = '0', { color, underline, bold, height, font } = {}) {
    this._cpCache = this._cpCache || new Map();
    const key = JSON.stringify([baseId, color, underline, bold, height, font]);
    if (this._cpCache.has(key)) return this._cpCache.get(key);
    const list = findDeep(this.header, 'hh:charProperties');
    const base = kids(list, 'hh:charPr').find((n) => attr(n, 'id') === String(baseId)) || kids(list, 'hh:charPr')[0];
    const n = clone(base);
    if (color) setAttr(n, 'textColor', color);
    if (height) setAttr(n, 'height', height);
    if (font) {
      const ids = this.font(font);
      const ref = kid(n, 'hh:fontRef');
      for (const [lang, id] of Object.entries(ids)) setAttr(ref, lang, id);
    }
    if (underline) {
      const u = kid(n, 'hh:underline');
      if (u) { setAttr(u, 'type', 'BOTTOM'); setAttr(u, 'shape', 'SOLID'); }
    }
    if (bold && !kid(n, 'hh:bold')) {
      const at = n.children.findIndex((c) => c.type === 'el' && c.name === 'hh:underline');
      n.children.splice(at < 0 ? n.children.length : at, 0, el('hh:bold'));
    }
    const id = this._append('hh:charProperties', 'hh:charPr', n);
    this._cpCache.set(key, id);
    return id;
  }

  /** 글꼴 이름 → 언어별 글꼴 id({hangul:'3', latin:'3', …}). 없으면 모든 언어에 더한다. */
  font(face) {
    this._fontCache = this._fontCache || new Map();
    if (this._fontCache.has(face)) return this._fontCache.get(face);
    const ids = {};
    for (const ff of kids(findDeep(this.header, 'hh:fontfaces'), 'hh:fontface')) {
      const fonts = kids(ff, 'hh:font');
      let f = fonts.find((x) => attr(x, 'face') === face);
      if (!f) {
        f = el('hh:font', { id: fonts.length, face, type: 'TTF', isEmbedded: 0 });
        ff.children.push(f);
        setAttr(ff, 'fontCnt', fonts.length + 1);
      }
      ids[String(attr(ff, 'lang')).toLowerCase()] = String(attr(f, 'id'));
    }
    this._fontCache.set(face, ids);
    return ids;
  }

  /** 문단 모양 복제(정렬, 왼쪽 여백, 내어쓰기(음수 indent)) */
  paraPr(baseId = '0', { align, left, indent } = {}) {
    this._ppCache = this._ppCache || new Map();
    const key = JSON.stringify([baseId, align, left, indent]);
    if (this._ppCache.has(key)) return this._ppCache.get(key);
    const list = findDeep(this.header, 'hh:paraProperties');
    const base = kids(list, 'hh:paraPr').find((n) => attr(n, 'id') === String(baseId)) || kids(list, 'hh:paraPr')[0];
    const n = clone(base);
    if (align) setAttr(kid(n, 'hh:align'), 'horizontal', align);
    if (left !== undefined) for (const m of walk(n)) if (m.type === 'el' && m.name === 'hc:left') setAttr(m, 'value', left);
    if (indent !== undefined) {
      // 한글이 저장하는 모양을 따른다: hp:case 값의 두 배를 hp:default에 둔다
      for (const sw of walk(n)) if (sw.type === 'el' && (sw.name === 'hp:case' || sw.name === 'hp:default')) {
        for (const m of walk(sw)) if (m.type === 'el' && m.name === 'hc:intent') setAttr(m, 'value', sw.name === 'hp:case' ? indent : indent * 2);
      }
    }
    const id = this._append('hh:paraProperties', 'hh:paraPr', n);
    this._ppCache.set(key, id);
    return id;
  }

  /** 실선 테두리 + 배경색 borderFill */
  filledBorder(face) {
    this._fills = this._fills || new Map();
    if (this._fills.has(face)) return this._fills.get(face);
    const base = kids(findDeep(this.header, 'hh:borderFills'), 'hh:borderFill').find((n) => attr(n, 'id') === this.solidBorder());
    const n = clone(base);
    n.children.push(el('hc:fillBrush', {}, [el('hc:winBrush', { faceColor: face, hatchColor: '#000000', alpha: 0 })]));
    const id = this._append('hh:borderFills', 'hh:borderFill', n);
    this._fills.set(face, id);
    return id;
  }

  /** 실선 테두리 borderFill */
  solidBorder() {
    if (this._border) return this._border;
    const side = (n) => el(n, { type: 'SOLID', width: '0.12 mm', color: '#000000' });
    const n = el('hh:borderFill', { id: 0, threeD: 0, shadow: 0, centerLine: 'NONE', breakCellSeparateLine: 0 }, [
      el('hh:slash', { type: 'NONE', Crooked: 0, isCounter: 0 }),
      el('hh:backSlash', { type: 'NONE', Crooked: 0, isCounter: 0 }),
      side('hh:leftBorder'), side('hh:rightBorder'), side('hh:topBorder'), side('hh:bottomBorder'),
      el('hh:diagonal', { type: 'SOLID', width: '0.1 mm', color: '#000000' }),
    ]);
    this._border = this._append('hh:borderFills', 'hh:borderFill', n);
    return this._border;
  }

  // ---------------------------------------------------------------- 저장
  async save() {
    const out = this.entries.map((e) => (this.parts.has(e.name)
      ? { name: e.name, data: serialize(this.parts.get(e.name)) }
      : e));
    return writeZip(out);
  }
}

function findDeep(root, tag) {
  for (const n of walk(root)) if (n.type === 'el' && n.name === tag) return n;
  throw new Error(`header.xml에 ${tag}이(가) 없습니다.`);
}

// ---------------------------------------------------------------- 문단 읽기/고치기
export function paraText(p) {
  let s = '';
  for (const r of kids(p, 'hp:run')) {
    for (const c of r.children) {
      if (c.type !== 'el') continue;
      if (c.name === 'hp:t') s += tText(c);
    }
  }
  return s;
}

function tText(t) {
  let s = '';
  for (const c of t.children) {
    if (c.type === 'text') s += c.value;
    else if (c.type === 'el' && c.name === 'hp:tab') s += '\t';
    else if (c.type === 'el' && c.name === 'hp:lineBreak') s += '\n';
  }
  return s;
}

function describe(p, section) {
  let hasTable = false; const cells = [];
  for (const n of walk(p)) {
    if (n.type === 'el' && n.name === 'hp:tbl') hasTable = true;
    if (n.type === 'el' && n.name === 'hp:subList') {
      for (const q of kids(n, 'hp:p')) cells.push(paraText(q));
    }
  }
  return { p, section, text: paraText(p), hasTable, tableText: cells.join('\n') };
}

/** 한글이 다시 계산하도록 줄 배치 캐시를 지운다 */
export function invalidateLayout(p) {
  p.children = p.children.filter((c) => !(c.type === 'el' && c.name === 'hp:linesegarray'));
}

export function lastCharPr(p) {
  const runs = kids(p, 'hp:run');
  for (let i = runs.length - 1; i >= 0; i--) if (kid(runs[i], 'hp:t')) return attr(runs[i], 'charPrIDRef');
  return runs.length ? attr(runs[runs.length - 1], 'charPrIDRef') : '0';
}

export function makeRun(str, charPrId) {
  return el('hp:run', { charPrIDRef: charPrId }, [str === '' ? el('hp:t') : el('hp:t', {}, [text(str)])]);
}

export function appendText(p, str, charPrId) {
  const at = p.children.findIndex((c) => c.type === 'el' && c.name === 'hp:linesegarray');
  const run = makeRun(str, charPrId ?? lastCharPr(p));
  if (at < 0) p.children.push(run); else p.children.splice(at, 0, run);
  invalidateLayout(p);
}

/**
 * 문단 글자 범위([[시작, 끝)] — paraText 기준)의 글자색을 바꾼다. 범위에 걸친 run은 쪼갠다.
 * 글 말고 다른 것(조판 부호 등)이 든 run은 쪼개지 않고 통째로 바꾼다.
 */
export function colorRanges(doc, p, ranges, color) {
  if (!ranges.length) return;
  const inR = (i) => ranges.some(([a, b]) => i >= a && i < b);
  const out = [];
  let off = 0;
  for (const c of p.children) {
    if (!(c.type === 'el' && c.name === 'hp:run')) { out.push(c); continue; }
    const ts = kids(c, 'hp:t');
    const s = ts.map(tText).join('');
    const cp = attr(c, 'charPrIDRef');
    const simple = s && c.children.every((x) => x.type === 'el' && x.name === 'hp:t') && ts.every((t) => t.children.every((x) => x.type === 'text'));
    if (!simple) {
      if (s && [...Array(s.length).keys()].some((k) => inR(off + k))) setAttr(c, 'charPrIDRef', doc.charPr(cp, { color }));
      out.push(c); off += s.length; continue;
    }
    let k = 0;
    while (k < s.length) {
      const on = inR(off + k);
      let e = k + 1; while (e < s.length && inR(off + e) === on) e++;
      out.push(makeRun(s.slice(k, e), on ? doc.charPr(cp, { color }) : cp));
      k = e;
    }
    off += s.length;
  }
  p.children = out;
  invalidateLayout(p);
}

/**
 * 문단 글의 at 위치(paraText 기준, 없으면 처음 나오는 곳)에 있는 from을 to로 바꾼다. 성공하면 true.
 * 서식 때문에 글이 run 여러 개로 나뉘어 있어도 되며, 새 글은 첫 run의 글자 모양을 따른다.
 */
export function replaceInPara(p, from, to, at = paraText(p).indexOf(from)) {
  if (!from || at < 0) return false;
  const end = at + from.length;
  const parts = [];
  let off = 0;
  for (const r of kids(p, 'hp:run')) for (const t of kids(r, 'hp:t')) for (const c of t.children) {
    const isText = c.type === 'text';
    const len = isText ? c.value.length : tText({ children: [c] }).length;
    if (len && off < end && off + len > at) {
      if (!isText) return false; // 탭·줄바꿈이 낀 글은 바꾸지 않는다
      parts.push([c, Math.max(0, at - off), Math.min(len, end - off)]);
    }
    off += len;
  }
  if (!parts.length) return false;
  parts.forEach(([c, a, b], i) => { c.value = c.value.slice(0, a) + (i ? '' : to) + c.value.slice(b); });
  invalidateLayout(p);
  return true;
}

/** 문단 뒤에 같은 모양의 새 문단을 넣는다 */
export function insertParaAfter(sectionRoot, p, str, charPrId) {
  const n = el('hp:p', {}, []);
  n.attrs = p.attrs.map(([k, v]) => [k, k === 'id' ? newId() : k === 'pageBreak' || k === 'columnBreak' ? '0' : v]);
  n.children.push(makeRun(str, charPrId ?? lastCharPr(p)));
  const i = sectionRoot.children.indexOf(p);
  sectionRoot.children.splice(i + 1, 0, n);
  return n;
}

/** 문단 뒤에 새 문단을 넣되 문단 모양은 model 문단을 따른다 */
export function insertStyledAfter(sectionRoot, p, str, charPrId, model) {
  const n = insertParaAfter(sectionRoot, p, str, charPrId);
  for (const k of ['paraPrIDRef', 'styleIDRef']) setAttr(n, k, attr(model, k));
  return n;
}

// ---------------------------------------------------------------- 새 문서 만들기
/**
 * 빈 문서에 문단과 표를 채워 만든다.
 * blocks: [{type:'p', runs:[{text, style}], align, size, bold} | {type:'table', widths:[], rows:[[{runs, align}]], header: n}]
 * style: 'u'(밑줄) | 'tag'(파란 글씨) | 'b'(굵게)
 */
export function buildDocument(blocks, { landscape = false, margin = null } = {}) {
  const doc = HwpxDoc.blank();
  const sec = doc.sectionRoot('Contents/section0.xml');
  const first = kids(sec, 'hp:p')[0];
  if (landscape) {
    for (const n of walk(first)) if (n.type === 'el' && n.name === 'hp:pagePr') {
      const w = attr(n, 'width'); setAttr(n, 'width', attr(n, 'height')); setAttr(n, 'height', w); setAttr(n, 'landscape', 'NARROWLY');
    }
  }
  let pageWidth = landscape ? 84186 - 8504 * 2 : 42520;
  if (margin) {
    for (const n of walk(first)) if (n.type === 'el' && n.name === 'hp:pagePr') {
      const m = kid(n, 'hp:margin');
      for (const [k, v] of Object.entries(margin)) setAttr(m, k, v);
      pageWidth = Number(attr(n, 'width')) - Number(attr(m, 'left')) - Number(attr(m, 'right'));
    }
  }
  // 첫 문단(구역 정의)의 빈 글자 run은 그대로 두고, 이후 문단을 붙인다.
  const cp = (style, size, bold, font) => {
    const o = {};
    if (font) o.font = font;
    if (style === 'u') o.underline = true;
    if (style === 'tag') o.color = '#0000FF';
    if (style === 'b' || bold) o.bold = true;
    if (size) o.height = size;
    return Object.keys(o).length ? doc.charPr('0', o) : '0';
  };
  const para = (b) => {
    const pp = b.align || b.left || b.indent ? doc.paraPr('0', { align: b.align, left: b.left, indent: b.indent }) : '0';
    const runs = (b.runs && b.runs.length ? b.runs : [{ text: '' }]).map((r) => makeRun(r.text, cp(r.style, b.size, r.bold || b.bold, b.font)));
    return el('hp:p', { id: newId(), paraPrIDRef: pp, styleIDRef: 0, pageBreak: 0, columnBreak: 0, merged: 0 }, runs);
  };
  let firstUsed = false;
  for (const b of blocks) {
    let node;
    if (b.type === 'table') node = table(doc, b, pageWidth, para);
    else node = para(b);
    if (!firstUsed && b.type !== 'table') {
      // 첫 블록은 구역 정의 문단에 글자 run만 옮겨 담는다
      first.children = first.children.filter((c) => !(c.type === 'el' && (c.name === 'hp:linesegarray')));
      const runs = kids(first, 'hp:run');
      const emptyRun = runs.find((r) => !kid(r, 'hp:secPr') && kid(r, 'hp:t'));
      if (emptyRun) first.children.splice(first.children.indexOf(emptyRun), 1);
      for (const r of kids(node, 'hp:run')) first.children.push(r);
      setAttr(first, 'paraPrIDRef', attr(node, 'paraPrIDRef'));
      firstUsed = true;
      continue;
    }
    firstUsed = true;
    sec.children.push(node);
  }
  for (const p of kids(sec, 'hp:p')) invalidateLayout(p);
  return doc;
}

function table(doc, b, pageWidth, para) {
  const border = doc.solidBorder();
  const total = b.widths.reduce((s, w) => s + w, 0);
  const width = b.width || pageWidth;
  const widths = b.widths.map((w) => Math.floor((w / total) * width));
  const rowH = 282;
  const cellPara = (c) => (pb) => para({ font: c.font, size: c.size, ...pb });
  // 셀 병합(rowSpan): 위에서 내려온 칸은 그 행에서 건너뛴다
  const taken = [];
  const rows = b.rows.map((cells, r) => {
    let col = 0;
    const tcs = cells.map((c) => {
      while (taken[r]?.[col]) col++;
      const ci = col;
      const rs = c.rowSpan || 1;
      for (let k = 1; k < rs; k++) (taken[r + k] = taken[r + k] || [])[ci] = true;
      col++;
      return el('hp:tc', {
        name: '', header: r < (b.header || 0) ? 1 : 0, hasMargin: 0, protect: 0, editable: 0, dirty: 1, borderFillIDRef: c.fill ? doc.filledBorder(c.fill) : border,
      }, [
        el('hp:subList', { id: '', textDirection: 'HORIZONTAL', lineWrap: 'BREAK', vertAlign: c.valign || 'TOP', linkListIDRef: 0, linkListNextIDRef: 0, textWidth: 0, textHeight: 0, hasTextRef: 0, hasNumRef: 0 },
          (c.paras || [{ runs: c.runs, align: c.align, bold: c.bold }]).map(cellPara(c))),
        el('hp:cellAddr', { colAddr: ci, rowAddr: r }),
        el('hp:cellSpan', { colSpan: 1, rowSpan: rs }),
        el('hp:cellSz', { width: widths[ci], height: (c.height || rowH) * (c.height ? 1 : rs) }),
        el('hp:cellMargin', { left: 510, right: 510, top: 141, bottom: 141 }),
      ]);
    });
    return el('hp:tr', {}, tcs);
  });
  const tbl = el('hp:tbl', {
    id: newId(), zOrder: 0, numberingType: 'TABLE', textWrap: 'TOP_AND_BOTTOM', textFlow: 'BOTH_SIDES', lock: 0, dropcapstyle: 'None',
    pageBreak: 'CELL', repeatHeader: b.header ? 1 : 0, rowCnt: b.rows.length, colCnt: b.widths.length, cellSpacing: 0, borderFillIDRef: border, noAdjust: 0,
  }, [
    el('hp:sz', { width: widths.reduce((s, w) => s + w, 0), widthRelTo: 'ABSOLUTE', height: rowH * b.rows.length, heightRelTo: 'ABSOLUTE', protect: 0 }),
    // treatAsChar 0(글자처럼 취급 해제): 쪽을 넘어갈 때 셀 단위로 나뉜다(pageBreak CELL)
    el('hp:pos', { treatAsChar: b.asChar === false ? 0 : 1, affectLSpacing: 0, flowWithText: 1, allowOverlap: 0, holdAnchorAndSO: 0, vertRelTo: 'PARA', horzRelTo: b.asChar === false ? 'PARA' : 'COLUMN', vertAlign: 'TOP', horzAlign: 'LEFT', vertOffset: 0, horzOffset: 0 }),
    el('hp:outMargin', { left: 0, right: 0, top: 0, bottom: 0 }),
    el('hp:inMargin', { left: 510, right: 510, top: 141, bottom: 141 }),
    ...rows,
  ]);
  return el('hp:p', { id: newId(), paraPrIDRef: 0, styleIDRef: 0, pageBreak: 0, columnBreak: 0, merged: 0 }, [
    el('hp:run', { charPrIDRef: 0 }, [tbl, el('hp:t')]),
  ]);
}
