// 파일 두 개(현행·개정안 HWPX) → 분석 → 산출물(HWPX)
import { HwpxDoc, buildDocument } from './hwpx.js';
import { writeZip } from './zip.js';
import { parseRule } from './rule.js';
import { compareRules, uncomparedWarnings } from './compare.js';
import * as O from './outputs.js';

/** 두 파일을 읽어 비교한다. 문서 객체는 산출물을 만들 때 다시 연다(원본 바이트를 건드리지 않음). */
export async function analyze(curBytes, revBytes) {
  const side = async (bytes) => {
    const doc = await HwpxDoc.open(bytes);
    const paras = doc.paragraphs();
    return { bytes, paras, rule: parseRule(paras) };
  };
  const cur = await side(curBytes);
  const rev = await side(revBytes);
  const result = compareRules(cur.rule, rev.rule);
  const warnings = [...result.warnings, ...uncomparedWarnings(cur, rev)];
  if (!rev.rule.articles.length) warnings.unshift('개정안에서 조문(제1조 …)을 찾지 못했습니다. 파일을 확인하세요.');
  if (!cur.rule.articles.length) warnings.unshift('현행 규정에서 조문(제1조 …)을 찾지 못했습니다. 파일을 확인하세요.');
  if (cur.rule.title && rev.rule.title && cur.rule.title !== rev.rule.title) warnings.push(`규정 제목이 다릅니다: 현행 "${cur.rule.title}", 개정안 "${rev.rule.title}". 다른 규정의 파일이 아닌지 확인하세요.`);
  return { cur, rev, changes: result.changes, warnings, terms: result.terms };
}

export const OUTPUT_KINDS = [
  { id: 'approval', name: '결재문서', label: '결재 문서(개정이유·요약·대비표)' },
  { id: 'tagged', name: '규정원본', label: '개정원문(태그 포함)' },
  { id: 'compare', name: '신구대비표', label: '신·구조문 대비표' },
  { id: 'amend', name: '일부개정', label: '개정문' },
  { id: 'reason', name: '개정이유', label: '개정이유(의결안)' },
];

export function baseName(title, date) {
  const d = /\d/.test(String(date || '')) ? String(date).replace(/\D/g, '').slice(0, 8) : String(date || '');
  const safe = (title || '규정').replace(/[\\/:*?"<>|]/g, '').trim();
  return `${safe}(${d})`;
}

/** 산출물 만들기. 반환: [{id, name(파일명), bytes, log?}] */
export async function produce(state, options, { reason = '', mainPoints = null, only = null } = {}) {
  const { cur, rev, changes } = state;
  const title = rev.rule.title || cur.rule.title;
  const base = baseName(title, options.revisionDate || (O.isDraft(options) ? '결재용' : ''));
  const want = (id) => !only || only.includes(id);
  const out = [];
  if (want('approval')) {
    const rows = O.comparisonRows(cur.rule, rev.rule, changes, options);
    const blocks = O.approvalBlocks({ title, reason, changes, rows });
    out.push({ id: 'approval', name: `${base}_결재문서.hwpx`, bytes: await buildDocument(blocks, { margin: O.COMPARE_STYLE.margin }).save() });
  }
  if (want('tagged')) {
    const doc = await HwpxDoc.open(rev.bytes);
    const paras = doc.paragraphs();
    const log = O.applyTags(doc, paras, parseRule(paras), changes, options, cur.rule);
    out.push({ id: 'tagged', name: `${base}_${O.isDraft(options) ? '개정안전문' : '규정원본'}.hwpx`, bytes: await doc.save(), log });
  }
  if (want('compare')) {
    const rows = O.comparisonRows(cur.rule, rev.rule, changes, options);
    out.push({ id: 'compare', name: `${base}_신구대비표.hwpx`, bytes: await buildDocument(O.comparisonBlocks(title, rows), { margin: O.COMPARE_STYLE.margin }).save() });
  }
  if (want('amend')) {
    const lines = O.amendmentLines(cur.rule, rev.rule, changes, cur.paras, rev.paras, options);
    out.push({ id: 'amend', name: `${base}_일부개정.hwpx`, bytes: await buildDocument(O.amendmentBlocks(lines)).save() });
  }
  if (want('reason')) {
    const blocks = O.reasonBlocks({ title, revisionDate: options.revisionDate, reason, mainPoints: mainPoints || O.summarize(changes) });
    out.push({ id: 'reason', name: `${base}_개정이유.hwpx`, bytes: await buildDocument(blocks).save() });
  }
  return out;
}

export async function bundle(files) {
  return writeZip(files.map((f) => ({ name: f.name, data: f.bytes })));
}
