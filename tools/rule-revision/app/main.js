// 화면 동작. 계산은 모두 src/ 모듈이 한다.
import { analyze, produce, bundle, baseName, OUTPUT_KINDS } from '../src/pipeline.js';
import { HwpBinaryError } from '../src/hwpx.js';
import { searchRule } from '../src/compare.js';
import { fullLines, cmpText } from '../src/rule.js';
import { norm } from '../src/tags.js';
import * as O from '../src/outputs.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const files = { cur: null, rev: null };
let state = null;
let mainPointsTouched = false;

// ---------------------------------------------------------------- 설정(브라우저에 기억)
const SETTINGS = ['revisionDate', 'enforceDate', 'docKind', 'tagStyle', 'hangBase', 'makeHyphen', 'tagBlue', 'addHistory'];
const KEY = 'rule-revision-settings';
function loadSettings() {
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const def = { revisionDate: today, enforceDate: '', docKind: '규정', tagStyle: '0', hangBase: true, makeHyphen: true, tagBlue: false, addHistory: true };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* 처음 */ }
  const s = { ...def, ...saved };
  for (const k of SETTINGS) { const e = $(k); if (e.type === 'checkbox') e.checked = !!s[k]; else e.value = s[k]; }
}
function readSettings() {
  const s = {};
  for (const k of SETTINGS) { const e = $(k); s[k] = e.type === 'checkbox' ? e.checked : e.value; }
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 저장 못 해도 동작 */ }
  return {
    revisionDate: s.revisionDate || null,
    enforceDate: s.enforceDate || null,
    docKind: s.docKind,
    tagStyle: Number(s.tagStyle),
    hangBase: s.hangBase,
    makeHyphen: s.makeHyphen,
    tagColor: s.tagBlue ? '#0000FF' : null,
    addHistory: s.addHistory,
  };
}

// ---------------------------------------------------------------- 파일 넣기
function setupDrop(id, which) {
  const box = $(id); const input = box.querySelector('input');
  const take = async (f) => {
    if (!f) return;
    box.classList.remove('ok', 'bad');
    box.querySelector('.file').textContent = f.name;
    if (/\.hwp$/i.test(f.name)) return fail(box, which, 'HWP 파일입니다. 한글에서 HWPX(한글 표준 문서)로 저장해서 넣어 주세요.');
    files[which] = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
    box.classList.add('ok');
    run();
  };
  input.addEventListener('change', () => take(input.files[0]));
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', () => box.classList.remove('over'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('over'); take(e.dataTransfer.files[0]); });
}
function fail(box, which, msg) {
  files[which] = null;
  box.classList.add('bad');
  box.querySelector('.file').textContent = msg;
  $('results').hidden = true;
}

async function run() {
  if (!files.cur || !files.rev) return;
  try {
    state = await analyze(files.cur.bytes, files.rev.bytes);
  } catch (e) {
    toast(e instanceof HwpBinaryError ? e.message : `파일을 읽지 못했습니다: ${e.message}`);
    $('results').hidden = true;
    return;
  }
  mainPointsTouched = false;
  render();
}

// ---------------------------------------------------------------- 화면 그리기
function render() {
  const opt = readSettings();
  const { changes } = state;
  $('results').hidden = false;

  const count = {};
  for (const c of changes) count[c.kind] = (count[c.kind] || 0) + 1;
  $('summary').innerHTML = changes.length
    ? `<span class="pill">${esc(state.rev.rule.title || '(제목 없음)')}</span>` + Object.entries(count).map(([k, n]) => `<span class="pill ${k}">${k} ${n}</span>`).join('')
    : '<span class="pill">바뀐 곳이 없습니다. 개정안 파일을 확인하세요.</span>';

  $('pane-changes').innerHTML = changes.map(changeCard).join('') || '<p class="empty">바뀐 곳이 없습니다.</p>';

  const nCheck = state.warnings.length + state.terms.length;
  $('checkBadge').hidden = !nCheck; $('checkBadge').textContent = nCheck;
  $('warnings').innerHTML = state.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('');
  $('terms').innerHTML = state.terms.length ? state.terms.map((t) => `<div class="term">
      <b>“${esc(t.from)}” → “${esc(t.to)}”</b> <span class="hint">(${esc(t.where.join(', '))}에서 바꿈)</span>
      <div>개정안에 “${esc(t.from)}”이(가) 남아 있는 곳:</div>
      <ul>${t.remaining.map((r) => `<li><b>${esc(r.loc)}</b> ${hl(r.text, t.from)}</li>`).join('')}</ul></div>`).join('')
    : '<p class="empty">찾은 누락이 없습니다.</p>';

  const rows = O.comparisonRows(state.cur.rule, state.rev.rule, changes, opt);
  const cell = (ps) => ps.map((p) => p.runs.map((r) => (r.style === 'u' ? `<u>${esc(r.text)}</u>` : esc(r.text))).join('')).join('\n');
  $('pane-compare').innerHTML = `<p class="c" style="text-align:center;font-weight:bold">신 ․ 구조문 대비표</p><p>[${esc(state.rev.rule.title)}]</p>
    <table class="cmp"><colgroup><col style="width:44%"><col style="width:44%"><col></colgroup>
    <tr><th>현   행</th><th>개 정 안</th><th>비 고</th></tr>
    ${rows.map((r) => `<tr><td>${cell(r.left)}</td><td>${cell(r.right)}</td><td></td></tr>`).join('')}</table>`;

  const lines = O.amendmentLines(state.cur.rule, state.rev.rule, changes, state.cur.paras, state.rev.paras, opt);
  $('pane-amend').innerHTML = `<div class="doc">${lines.map((l) => (l.kind === 'title' || l.kind === 'addenda-title' ? `<div class="c">${esc(l.text)}</div>` : `<div>${esc(l.text)}</div>`)).join('')}</div>`;

  if (!mainPointsTouched) $('mainPoints').value = O.summarize(changes).join('\n');

  const base = baseName(state.rev.rule.title || state.cur.rule.title, opt.revisionDate);
  $('downloads').innerHTML = `<button class="btn primary" id="dl-all">모두 내려받기 (ZIP)</button>`
    + OUTPUT_KINDS.map((k) => `<button class="btn" data-dl="${k.id}" title="${esc(`${base}_${k.name}.hwpx`)}">${k.label}</button>`).join('');
  $('dl-all').onclick = () => download(null);
  for (const b of document.querySelectorAll('[data-dl]')) b.onclick = () => download([b.dataset.dl]);
  $('log').textContent = '';
}

function changeCard(c) {
  let left = ''; let right = '';
  const lines = (n) => fullLines(n).map((l) => esc(l.text)).join('\n');
  if (c.kind === '삭제') { left = `<del>${lines(c.cur)}</del>`; right = c.rev ? esc(norm(c.rev.text) || '삭제') : '<span class="empty">(통째로 빠짐 → 번호를 남기고 삭제 표시)</span>'; }
  else if (c.kind === '신설' || c.kind === '본조신설') { left = c.cur ? esc(norm(c.cur.text)) : '<span class="empty">(없음)</span>'; right = `<ins>${lines(c.rev)}</ins>`; }
  else {
    const a = c.kind === '제목개정' ? norm(c.cur.title || '') : cmpText(c.cur);
    const b = c.kind === '제목개정' ? norm(c.rev.title || '') : cmpText(c.rev);
    const d = O.charDiff(a, b);
    left = d.filter((s) => s.op !== '+').map((s) => (s.op === '-' ? `<del>${esc(s.text)}</del>` : esc(s.text))).join('');
    right = d.filter((s) => s.op !== '-').map((s) => (s.op === '+' ? `<ins>${esc(s.text)}</ins>` : esc(s.text))).join('');
    if (c.kind === '제목개정') { left = `(${left})`; right = `(${right})`; }
  }
  return `<div class="change"><div class="head"><span class="pill ${c.kind}">${c.kind}</span><span class="loc">${esc(c.loc)}</span></div>
    <div class="body"><div><span class="lab">현행</span>${left}</div><div><span class="lab">개정안</span>${right}</div></div></div>`;
}

function hl(text, word) {
  return esc(text).split(esc(word)).join(`<mark>${esc(word)}</mark>`);
}

function search() {
  const w = $('q').value.trim();
  if (!state || !w) { $('qres').innerHTML = ''; return; }
  const part = (rule, name) => {
    const r = searchRule(rule, w);
    return `<h4>${name} (${r.length}곳)</h4>` + (r.length ? `<ul>${r.map((x) => `<li><b>${esc(x.loc)}</b> ${hl(x.text, w)}</li>`).join('')}</ul>` : '<p class="empty">없음</p>');
  };
  $('qres').innerHTML = part(state.rev.rule, '개정안') + part(state.cur.rule, '현행');
}

// ---------------------------------------------------------------- 내려받기
async function download(only) {
  const opt = readSettings();
  if (!opt.revisionDate) { toast('개정일을 넣어 주세요.'); $('revisionDate').focus(); return; }
  const mainPoints = $('mainPoints').value.split('\n').filter((l) => l.trim());
  const out = await produce(state, opt, { reason: $('reason').value, mainPoints, only });
  const tagged = out.find((f) => f.id === 'tagged');
  $('log').textContent = tagged ? `개정원문에 넣은 것: ${tagged.log.length ? tagged.log.join(' · ') : '없음(이미 같은 날짜 태그가 있음)'}` : '';
  if (out.length === 1) save(out[0].name, out[0].bytes);
  else save(`${baseName(state.rev.rule.title, opt.revisionDate)}_개정산출물.zip`, await bundle(out));
}

function save(name, bytes) {
  const url = URL.createObjectURL(new Blob([bytes], { type: name.endsWith('.zip') ? 'application/zip' : 'application/hwp+zip' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`${name} 저장`);
}

let toastTimer;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3500);
}

// ---------------------------------------------------------------- 시작
loadSettings();
setupDrop('drop-cur', 'cur');
setupDrop('drop-rev', 'rev');
for (const k of SETTINGS) $(k).addEventListener('change', () => { readSettings(); if (state) render(); });
for (const b of document.querySelectorAll('#tabs button')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('#tabs button')) x.classList.toggle('on', x === b);
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.id === `pane-${b.dataset.pane}`);
  });
}
$('mainPoints').addEventListener('input', () => { mainPointsTouched = true; });
$('qbtn').addEventListener('click', search);
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
