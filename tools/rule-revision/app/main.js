// 화면 동작. 계산은 모두 src/ 모듈이 한다.
import { analyze, produce, bundle, baseName, OUTPUT_KINDS } from '../src/pipeline.js';
import { HwpBinaryError, HwpxDoc } from '../src/hwpx.js';
import { searchRule } from '../src/compare.js';
import { fullLines, cmpText, keyCompare } from '../src/rule.js';
import { norm, fmtDate } from '../src/tags.js';
import * as O from '../src/outputs.js';
import { saveJob, getJob, deleteJob, listJobs } from './store.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const files = { cur: null, rev: null };
let state = null; // analyze() 결과
let job = null; // 저장되는 작업
let filterKey = null; // 바뀐 곳: 고른 조
let view = 'setup';
let taggedCache = null;

const TITLES = { setup: '파일·설정', changes: '바뀐 곳', check: '점검', compare: '신구조문 대비표', amend: '개정문', tagged: '개정원문', reason: '개정이유', jobs: '작업 목록', guide: '사용 안내' };
const WORK_VIEWS = ['setup', 'changes', 'check', 'compare', 'amend', 'tagged', 'reason'];

// ---------------------------------------------------------------- 설정
const SETTINGS = ['revisionDate', 'enforceDate', 'docKind', 'tagStyle', 'hangBase', 'makeHyphen', 'tagBlue', 'addHistory', 'addAddenda'];
const KEY = 'rule-revision-settings';
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const DEFAULTS = { revisionDate: '', enforceDate: '', docKind: '규정', tagStyle: '0', hangBase: true, makeHyphen: true, tagBlue: false, addHistory: true, addAddenda: true };

function applySettings(s) {
  for (const k of SETTINGS) { const e = $(k); if (e.type === 'checkbox') e.checked = !!s[k]; else e.value = s[k] ?? ''; }
}
function formSettings() {
  const s = {};
  for (const k of SETTINGS) { const e = $(k); s[k] = e.type === 'checkbox' ? e.checked : e.value; }
  return s;
}
function options() {
  const s = formSettings();
  return {
    revisionDate: s.revisionDate || null, enforceDate: s.enforceDate || null, docKind: s.docKind, tagStyle: Number(s.tagStyle),
    hangBase: s.hangBase, makeHyphen: s.makeHyphen, tagColor: s.tagBlue ? '#0000FF' : null, addHistory: s.addHistory, addAddenda: s.addAddenda,
  };
}
function loadDefaults() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* 처음 */ }
  applySettings({ ...DEFAULTS, ...saved, revisionDate: today(), enforceDate: '' });
}
function rememberDefaults() {
  const { revisionDate, enforceDate, ...rest } = formSettings();
  try { localStorage.setItem(KEY, JSON.stringify(rest)); } catch { /* 저장 못 해도 동작 */ }
}

// ---------------------------------------------------------------- 화면 전환
function show(v) {
  view = v;
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `v-${v}`;
  for (const b of document.querySelectorAll('#menu button')) b.classList.toggle('on', b.dataset.view === v);
  const page = WORK_VIEWS.includes(v) ? 'work' : v;
  for (const b of document.querySelectorAll('#gnb button')) b.classList.toggle('on', b.dataset.page === page);
  $('pageTitle').textContent = TITLES[v];
  $('crumb').innerHTML = page === 'work' ? `› HOME › 규정 개정 › <b>${TITLES[v]}</b>` : `› HOME › <b>${TITLES[v]}</b>`;
  if (v === 'jobs') renderJobs();
  if (v === 'tagged') renderTagged();
  window.scrollTo(0, 0);
}
let lastWorkView = 'setup';
function goPage(p) {
  if (p === 'work') show(lastWorkView);
  else { if (WORK_VIEWS.includes(view)) lastWorkView = view; show(p); }
}

// ---------------------------------------------------------------- 파일 넣기
function setupDrop(id, which) {
  const box = $(id); const input = box.querySelector('input');
  const take = async (f) => {
    if (!f) return;
    if (/\.hwp$/i.test(f.name)) return setDrop(which, 'bad', `${f.name} — HWP 파일입니다. 한글에서 HWPX로 저장해서 넣어 주세요`);
    files[which] = { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
    setDrop(which, 'ok', f.name);
    run();
  };
  input.addEventListener('change', () => { take(input.files[0]); input.value = ''; });
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', () => box.classList.remove('over'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('over'); take(e.dataTransfer.files[0]); });
}
const DROP_HINT = { cur: '지금 시행 중인 규정 HWPX를 끌어 놓거나 선택', rev: '내용만 고친 규정 전문 HWPX (태그는 없어도 됨)' };
function setDrop(which, cls, text) {
  const box = $(`drop-${which}`);
  box.classList.remove('ok', 'bad');
  if (cls) box.classList.add(cls);
  box.querySelector('.file').textContent = text ?? DROP_HINT[which];
  if (cls === 'bad') files[which] = null;
}

async function run() {
  if (!files.cur || !files.rev) { updateChrome(); return; }
  try {
    state = await analyze(files.cur.bytes, files.rev.bytes);
  } catch (e) {
    state = null;
    toast(e instanceof HwpBinaryError ? e.message : `파일을 읽지 못했습니다: ${e.message}`);
    updateChrome();
    return;
  }
  if (!job) job = { id: `${Date.now()}`, reason: '', mainPoints: '', mainPointsTouched: false };
  if (!job.mainPointsTouched) $('mainPoints').value = O.summarize(state.changes).join('\n');
  filterKey = null;
  render();
  await persist();
}

// ---------------------------------------------------------------- 작업 저장
let saveTimer;
async function persist() {
  if (!job || !state) return;
  Object.assign(job, {
    title: state.rev.rule.title || state.cur.rule.title || '제목 없는 규정',
    settings: formSettings(),
    cur: files.cur, rev: files.rev,
    changes: state.changes.length,
    reason: $('reason').value, mainPoints: $('mainPoints').value,
    updatedAt: Date.now(),
  });
  try { await saveJob(job); } catch (e) { $('log').textContent = `작업을 저장하지 못했습니다: ${e.message}`; }
}
function persistSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(persist, 600); }

async function openJob(id) {
  const j = await getJob(id);
  if (!j) { toast('작업을 찾지 못했습니다'); return; }
  job = j;
  applySettings({ ...DEFAULTS, ...j.settings });
  files.cur = j.cur; files.rev = j.rev;
  setDrop('cur', 'ok', j.cur.name); setDrop('rev', 'ok', j.rev.name);
  $('reason').value = j.reason || '';
  $('mainPoints').value = j.mainPoints || '';
  await run();
  lastWorkView = 'changes';
  show('changes');
  toast(`${j.title} 작업을 열었습니다`);
}

function newJob() {
  job = null; state = null; filterKey = null;
  files.cur = null; files.rev = null;
  setDrop('cur', null); setDrop('rev', null);
  $('reason').value = ''; $('mainPoints').value = '';
  loadDefaults();
  updateChrome();
  lastWorkView = 'setup';
  show('setup');
}

// ---------------------------------------------------------------- 그리기
function updateChrome() {
  const on = !!state;
  for (const b of document.querySelectorAll('#menu button')) if (b.dataset.view !== 'setup') b.disabled = !on;
  for (const b of document.querySelectorAll('[data-dl]')) b.disabled = !on;
  $('dl-all').disabled = !on; $('goChanges').disabled = !on;
  if (!on) {
    $('cntChanges').textContent = ''; $('cntCheck').textContent = '';
    $('jobInfo').innerHTML = files.cur || files.rev ? `${files.cur ? '현행 규정' : '개정안'} 파일을 넣었습니다.<br>${files.cur ? '개정안' : '현행 규정'} 파일을 넣어 주세요` : '진행 중인 작업이 없습니다';
    if (WORK_VIEWS.includes(view) && view !== 'setup') show('setup');
    return;
  }
  const o = options();
  const nCheck = state.warnings.length + state.terms.length;
  $('cntChanges').textContent = `${state.changes.length}건`;
  $('cntCheck').textContent = nCheck ? `${nCheck}건` : '';
  $('cntCheck').classList.toggle('warn', nCheck > 0);
  $('jobInfo').innerHTML = `<b>${esc(state.rev.rule.title || '제목 없는 규정')}</b><br>개정일 : ${o.revisionDate ? esc(fmtDate(o.revisionDate)) : '<span class="num">미입력</span>'}<br>바뀐 곳 : <span class="num">${state.changes.length}</span>건 · 점검 <span class="num">${nCheck}</span>건`;
}

function render() {
  taggedCache = null;
  updateChrome();
  if (!state) return;
  const o = options();
  renderChanges();
  renderCheck();

  const rows = O.comparisonRows(state.cur.rule, state.rev.rule, state.changes, o);
  const cell = (ps) => ps.map((p) => `<p>${p.runs.map((r) => (r.style === 'u' ? `<u>${esc(r.text)}</u>` : esc(r.text))).join('')}</p>`).join('');
  const span = (i) => { let n = 1; while (rows[i + n] && rows[i + n].jo.key === rows[i].jo.key) n++; return n; };
  const joCell = (r, i) => (i && rows[i - 1].jo.key === r.jo.key ? '' : `<td class="jo" rowspan="${span(i)}">${esc(r.jo.label)}${r.jo.title ? `<br>(${esc(r.jo.title)})` : ''}</td>`);
  $('compareSheet').innerHTML = `<div class="sheet cmp"><p class="h">□ 신 ․ 구조문 대비표</p>
    <table><colgroup><col style="width:14%"><col style="width:43%"><col style="width:43%"></colgroup>
    <thead><tr>${O.COMPARE_STYLE.heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, i) => `<tr>${joCell(r, i)}<td>${cell(r.left)}</td><td>${cell(r.right)}</td></tr>`).join('')}</tbody></table></div>`;

  const lines = O.amendmentLines(state.cur.rule, state.rev.rule, state.changes, state.cur.paras, state.rev.paras, o);
  $('amendSheet').innerHTML = `<div class="sheet narrow">${lines.map((l) => (l.kind === 'title' ? `<p class="t">${esc(l.text)}</p>` : l.kind === 'addenda-title' ? `<p class="c">${esc(l.text)}</p>` : `<p>${esc(l.text)}</p>`)).join('')}</div>`;

  const base = baseName(state.rev.rule.title || state.cur.rule.title, o.revisionDate || (O.isDraft(o) ? '결재용' : ''));
  for (const b of document.querySelectorAll('[data-dl]')) {
    const k = OUTPUT_KINDS.find((x) => x.id === b.dataset.dl);
    b.title = `${base}_${k.id === 'tagged' && O.isDraft(o) ? '개정안전문' : k.name}.hwpx`;
  }
  if (view === 'tagged') renderTagged();
}

const topOf = (n) => { let x = n; while (x.parent) x = x.parent; return x; };

function renderChanges() {
  const { changes } = state;
  $('ruleTitle').textContent = state.rev.rule.title || '제목 없는 규정';

  // 조문 나무: 개정안 순서, 현행에만 있는 조는 번호 자리에 끼움
  const byJo = new Map();
  for (const c of changes) {
    const k = topOf(c.rev || c.cur).key;
    if (!byJo.has(k)) byJo.set(k, new Set());
    byJo.get(k).add(c.kind);
  }
  const arts = [...state.rev.rule.articles];
  for (const a of state.cur.rule.articles) if (!arts.some((b) => b.key === a.key)) {
    const at = arts.findIndex((b) => keyCompare(b.key, a.key) > 0);
    arts.splice(at < 0 ? arts.length : at, 0, { ...a, curOnly: true });
  }
  const heads = state.rev.rule.headings;
  let hi = 0; let html = `<li><button class="all${filterKey ? '' : ' on'}" data-key="">전체 (${state.rev.rule.articles.length}개 조)</button></li>`;
  for (const a of arts) {
    while (!a.curOnly && hi < heads.length && heads[hi].idx < a.paras[0]) html += `<li class="hd">${esc(heads[hi++].text)}</li>`;
    const kinds = byJo.get(a.key);
    const label = `${a.label}${a.title ? `(${a.title})` : ''}`;
    const tag = kinds ? [...kinds].map((k) => `<span class="k ${k}">${k}</span>`).join('') : '';
    html += `<li><button class="${kinds ? '' : 'same'}${filterKey === a.key ? ' on' : ''}" data-key="${esc(a.key)}" title="${esc(label)}">${esc(label)}${tag}</button></li>`;
  }
  $('tree').innerHTML = html;
  filterTree();

  const shown = filterKey ? changes.filter((c) => topOf(c.rev || c.cur).key === filterKey) : changes;
  const sel = filterKey && arts.find((a) => a.key === filterKey);
  $('filterName').textContent = sel ? `(${sel.label}${sel.title ? `(${sel.title})` : ''})` : '(전체)';
  $('totalChanges').textContent = shown.length;
  const count = {};
  for (const c of shown) count[c.kind] = (count[c.kind] || 0) + 1;
  $('kindCounts').innerHTML = Object.entries(count).map(([k, n]) => `${k} ${n}`).join(' · ');
  $('changeRows').innerHTML = shown.length
    ? shown.map((c, i) => changeRow(c, i + 1)).join('')
    : `<tr class="empty"><td colspan="5">${filterKey ? '이 조는 바뀐 곳이 없습니다' : '바뀐 곳이 없습니다. 개정안 파일이 맞는지 확인하세요'}</td></tr>`;
}

function filterTree() {
  const q = $('treeQ').value.trim();
  for (const li of $('tree').children) {
    const b = li.querySelector('button');
    if (b && !b.classList.contains('all')) li.hidden = !!q && !b.textContent.includes(q);
    if (li.classList.contains('hd')) li.hidden = !!q;
  }
}

function changeRow(c, i) {
  let left = ''; let right = '';
  const lines = (n) => fullLines(n).map((l) => esc(l.text)).join('\n');
  if (c.kind === '삭제') { left = `<del>${lines(c.cur)}</del>`; right = c.rev ? esc(norm(c.rev.text) || '삭제') : '<span class="muted">개정안에서 빠짐 → 번호를 남기고 삭제로 표시</span>'; }
  else if (c.kind === '신설' || c.kind === '본조신설') { left = c.cur ? esc(norm(c.cur.text)) : '<span class="muted">없음</span>'; right = `<ins>${lines(c.rev)}</ins>`; }
  else {
    const a = c.kind === '제목개정' ? norm(c.cur.title || '') : cmpText(c.cur);
    const b = c.kind === '제목개정' ? norm(c.rev.title || '') : cmpText(c.rev);
    const d = O.charDiff(a, b);
    left = d.filter((s) => s.op !== '+').map((s) => (s.op === '-' ? `<del>${esc(s.text)}</del>` : esc(s.text))).join('');
    right = d.filter((s) => s.op !== '-').map((s) => (s.op === '+' ? `<ins>${esc(s.text)}</ins>` : esc(s.text))).join('');
    if (c.kind === '제목개정') { left = `(${left})`; right = `(${right})`; }
  }
  return `<tr><td class="n">${i}</td><td>${esc(c.loc)}</td><td class="c"><span class="k ${c.kind}">${c.kind}</span></td><td class="txt">${left}</td><td class="txt">${right}</td></tr>`;
}

function renderCheck() {
  $('warnings').innerHTML = state.warnings.length
    ? state.warnings.map((w) => `<div class="msg">${esc(w)}</div>`).join('')
    : '<div class="msg none">확인할 것이 없습니다</div>';
  let n = 0;
  $('termRows').innerHTML = state.terms.length
    ? state.terms.map((t) => `<tr><td class="n">${++n}</td><td>“${esc(t.from)}” → “${esc(t.to)}”</td><td>${esc(t.where.join(', '))}</td>
        <td>${t.remaining.map((r) => `<div><b>${esc(r.loc)}</b> ${hl(r.text, t.from)}</div>`).join('')}</td></tr>`).join('')
    : '<tr class="empty"><td colspan="4">개정안에 남아 있는 옛 용어가 없습니다</td></tr>';
  if ($('q').value.trim()) search();
}

function hl(text, word) {
  return esc(text).split(esc(word)).join(`<mark>${esc(word)}</mark>`);
}

function search() {
  const w = $('q').value.trim();
  if (!state || !w) { $('qtable').hidden = true; return; }
  const rows = [...searchRule(state.rev.rule, w).map((r) => ['개정안', r]), ...searchRule(state.cur.rule, w).map((r) => ['현행', r])];
  $('qtable').hidden = false;
  $('qrows').innerHTML = rows.length
    ? rows.map(([doc, r], i) => `<tr><td class="n">${i + 1}</td><td class="c">${doc}</td><td>${esc(r.loc)}</td><td>${hl(r.text, w)}</td></tr>`).join('')
    : `<tr class="empty"><td colspan="4">“${esc(w)}”이(가) 나오는 곳이 없습니다</td></tr>`;
}

// 개정원문 미리보기: 실제로 만들 파일을 만들어 다시 읽는다
async function renderTagged() {
  if (!state) return;
  const o = options();
  if (!o.revisionDate && !O.isDraft(o)) { $('taggedSheet').innerHTML = '<div class="msg">개정일을 넣으면 태그를 넣은 원문을 보여 줍니다</div>'; $('tagCount').textContent = 0; return; }
  if (!taggedCache) {
    const [f] = await produce(state, o, { only: ['tagged'] });
    const doc = await HwpxDoc.open(f.bytes);
    taggedCache = { log: f.log, texts: doc.paragraphs().map((p) => p.text) };
  }
  const d = o.revisionDate ? fmtDate(o.revisionDate).replace(/\.$/, '') : null;
  const isNew = (part) => (d ? part.includes(d) : /^<(개정|신설|삭제)>$|^\[(본조신설|제목개정)\]$|\. 00\.?$/.test(part.trim()));
  const mark = (t) => t.split(/(<[^<>]*>|\[[^[\]]*\]|\([^()]*\d{4}\.[^()]*\)|^\s*개\s*정\s+\d{4}\.[\d. ]+$)/).map((part, i) => (i % 2 && isNew(part) ? `<span class="tag">${esc(part)}</span>` : esc(part))).join('');
  $('tagCount').textContent = taggedCache.log.length;
  $('taggedSheet').innerHTML = `<div class="sheet narrow">${taggedCache.texts.map((t) => `<p>${mark(t)}</p>`).join('')}</div>`;
}

// ---------------------------------------------------------------- 작업 목록
async function renderJobs() {
  let jobs = [];
  try { jobs = await listJobs(); } catch (e) { $('jobRows').innerHTML = `<tr class="empty"><td colspan="7">작업 목록을 읽지 못했습니다: ${esc(e.message)}</td></tr>`; return; }
  $('jobTotal').textContent = jobs.length;
  const when = (t) => { const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  $('jobRows').innerHTML = jobs.length ? jobs.map((j, i) => `<tr class="${job && job.id === j.id ? 'cur' : ''}">
      <td class="n">${i + 1}</td><td>${esc(j.title)}</td><td class="c">${j.settings?.revisionDate ? esc(fmtDate(j.settings.revisionDate)) : '-'}</td>
      <td class="c">${j.changes}건</td><td class="muted">${esc(j.cur.name)} / ${esc(j.rev.name)}</td><td class="c">${when(j.updatedAt)}</td>
      <td class="c"><button class="btn sm" data-open="${esc(j.id)}">열기</button> <button class="btn sm line" data-del="${esc(j.id)}">삭제</button></td></tr>`).join('')
    : '<tr class="empty"><td colspan="7">저장된 작업이 없습니다. 파일을 넣으면 작업이 저장됩니다</td></tr>';
}

// ---------------------------------------------------------------- 내려받기
async function download(only) {
  if (!state) return;
  const o = options();
  if (!o.revisionDate && !O.isDraft(o)) { toast('개정일을 넣어 주세요(결재용 태그는 비워도 됨)'); show('setup'); $('revisionDate').focus(); return; }
  const mainPoints = $('mainPoints').value.split('\n').filter((l) => l.trim());
  const out = await produce(state, o, { reason: $('reason').value, mainPoints, only });
  const tagged = out.find((f) => f.id === 'tagged');
  $('log').textContent = tagged ? `개정원문에 넣은 태그 ${tagged.log.length}개${tagged.log.length ? '' : ' (같은 날짜 태그가 이미 있음)'}` : '';
  if (out.length === 1) save(out[0].name, out[0].bytes);
  else save(`${baseName(state.rev.rule.title, o.revisionDate || '결재용')}_개정산출물.zip`, await bundle(out));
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
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3000);
}

// ---------------------------------------------------------------- 시작
loadDefaults();
setupDrop('drop-cur', 'cur');
setupDrop('drop-rev', 'rev');
for (const k of SETTINGS) $(k).addEventListener('change', () => { rememberDefaults(); if (state) { render(); persistSoon(); } else updateChrome(); });
for (const b of document.querySelectorAll('#menu button')) b.addEventListener('click', () => { lastWorkView = b.dataset.view; show(b.dataset.view); });
for (const b of document.querySelectorAll('[data-page]')) b.addEventListener('click', () => goPage(b.dataset.page));
$('tree').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; filterKey = b.dataset.key || null; renderChanges(); });
$('treeQ').addEventListener('input', filterTree);
$('jobRows').addEventListener('click', async (e) => {
  const o = e.target.closest('[data-open]'); const d = e.target.closest('[data-del]');
  if (o) openJob(o.dataset.open);
  if (d && confirm('이 작업을 목록에서 지울까요? 원래 HWPX 파일은 지워지지 않습니다.')) {
    await deleteJob(d.dataset.del);
    if (job && job.id === d.dataset.del) job = null;
    renderJobs();
  }
});
$('goChanges').addEventListener('click', () => { lastWorkView = 'changes'; show('changes'); });
$('newJob').addEventListener('click', newJob);
$('newJob2').addEventListener('click', newJob);
$('dl-all').addEventListener('click', () => download(null));
for (const b of document.querySelectorAll('[data-dl]')) b.addEventListener('click', () => download([b.dataset.dl]));
for (const b of document.querySelectorAll('[data-print]')) b.addEventListener('click', () => window.print());
$('reason').addEventListener('input', persistSoon);
$('mainPoints').addEventListener('input', () => { if (job) job.mainPointsTouched = true; persistSoon(); });
$('resetPoints').addEventListener('click', () => { if (!state) return; $('mainPoints').value = O.summarize(state.changes).join('\n'); if (job) job.mainPointsTouched = false; persistSoon(); });
$('qbtn').addEventListener('click', search);
$('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
show('setup');
