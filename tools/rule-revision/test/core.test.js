import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT, REVISED, makeDoc } from './fixtures.js';
import { HwpxDoc, HwpBinaryError, buildDocument } from '../src/hwpx.js';
import { readZip, writeZip } from '../src/zip.js';
import { parseRule } from '../src/rule.js';
import { compareRules } from '../src/compare.js';
import { tag, mergeTrailingTag, stripTags, isDeletedText } from '../src/tags.js';
import * as O from '../src/outputs.js';

const opt = { revisionDate: '2025-12-11', enforceDate: '2026-01-01' };

async function load() {
  const a = await makeDoc(CURRENT); const b = await makeDoc(REVISED);
  const pa = a.paragraphs(); const pb = b.paragraphs();
  const ra = parseRule(pa); const rb = parseRule(pb);
  return { a, b, pa, pb, ra, rb, cmp: compareRules(ra, rb) };
}
const runsText = (p) => p.runs.map((r) => (r.style === 'u' ? `_${r.text}_` : r.text)).join('');

test('zip: 쓰고 읽기, mimetype이 맨 앞·무압축', async () => {
  const bytes = await writeZip([{ name: 'a.txt', data: new TextEncoder().encode('가나다'.repeat(50)) }, { name: 'mimetype', data: new TextEncoder().encode('application/hwp+zip') }]);
  assert.equal(new TextDecoder().decode(bytes.slice(30, 38)), 'mimetype');
  const back = await readZip(bytes);
  assert.equal(new TextDecoder().decode(back.find((e) => e.name === 'a.txt').data), '가나다'.repeat(50));
});

test('HWP(바이너리) 파일은 안내 오류', async () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  await assert.rejects(HwpxDoc.open(ole), HwpBinaryError);
});

test('태그 문자열', () => {
  assert.equal(tag('개정', '2025-12-11'), '<개정 2025. 12. 11.>');
  assert.equal(tag('삭제', '2025-12-11'), '삭제<2025. 12. 11.>');
  assert.equal(tag('본조신설', '2025-12-11'), '[본조신설 2025. 12. 11.]');
  assert.equal(tag('개정', '2025-12-11', { style: 1 }), '(개정 2025. 12. 11.)');
  assert.deepEqual(mergeTrailingTag('본문 <개정 2020. 7. 24.>', '개정', '2025-12-11').to, '<개정 2020. 7. 24., 2025. 12. 11.>');
  assert.deepEqual(mergeTrailingTag('본문 <신설 2020. 7. 24.>', '개정', '2025-12-11').to, '<신설 2020. 7. 24., 개정 2025. 12. 11.>');
  assert.equal(stripTags('글 <개정 2020. 7. 24., 2021. 1. 1.> [본조신설 2019. 1. 1.]'), '글');
  assert.ok(isDeletedText('삭제<2021. 3. 19.>'));
});

test('구조 읽기', async () => {
  const { ra } = await load();
  assert.equal(ra.title, '연구윤리 규정');
  assert.equal(ra.history.length, 2);
  assert.deepEqual(ra.articles.map((x) => x.label), ['제1조', '제2조', '제3조', '제4조']);
  const j3 = ra.articles[2];
  assert.equal(j3.title, '적용범위');
  assert.deepEqual(j3.children.map((x) => x.label), ['①', '②']);
  assert.deepEqual(j3.children[0].children.map((x) => x.label), ['1.', '2.']);
  assert.equal(ra.addenda.length, 1);
});

test('바뀐 곳 찾기', async () => {
  const { cmp } = await load();
  assert.deepEqual(cmp.changes.map((c) => `${c.kind} ${c.loc}`), [
    '개정 제1조', '삭제 제2조', '본조신설 제2조의2', '삭제 제3조제1항제2호', '신설 제3조제1항제3호', '개정 제4조',
  ]);
  assert.deepEqual(cmp.warnings, []);
});

test('개정문', async () => {
  const { ra, rb, pa, pb, cmp } = await load();
  const lines = O.amendmentLines(ra, rb, cmp.changes, pa, pb, opt).map((l) => l.text);
  assert.deepEqual(lines, [
    '규정  제        호',
    '연구윤리 규정 일부개정규정안',
    '연구윤리 규정 일부를 다음과 같이 개정한다.',
    '제1조 중 “기여함을”을 “공헌함을”로 한다.',
    '제2조를 삭제한다.',
    '제2조의2를 다음과 같이 신설한다.',
    '제2조의2(연구부정행위) 연구부정행위란 위조, 변조, 표절을 말한다.',
    '제3조제1항제2호를 삭제한다.',
    '제3조제1항제3호를 다음과 같이 신설한다.',
    ' 3. 학생연구원',
    '제4조 중 “7명”을 “9명”으로 한다.',
    '부      칙',
    '이 규정은 2026년 1월 1일부터 시행한다.',
  ]);
});

test('조사 고르기', () => {
  assert.equal(O.eulReul('제1항'), '을');
  assert.equal(O.eulReul('제2호'), '를');
  assert.equal(O.eulReul('제3조'), '를');
  assert.equal(O.ro('9명'), '으로');
  assert.equal(O.ro('공헌함을'), '로');
  assert.equal(O.ro('30일'), '로'); // ㄹ 받침
  assert.equal(O.ro('10'), '으로'); // 십
});

test('신구조문대비표', async () => {
  const { ra, rb, cmp } = await load();
  const rows = O.comparisonRows(ra, rb, cmp.changes, opt);
  const flat = rows.map((r) => [r.left.map(runsText), r.right.map(runsText)]);
  assert.equal(rows.length, 5);
  assert.equal(flat[0][0][0], '제1조(목적) 이 규정은 연구윤리 확립에 _기여_함을 목적으로 한다.');
  assert.match(flat[0][1][0], /^제1조\(목적\) [－ ]+_공헌_－－ /);
  assert.deepEqual(flat[1][1], ['<삭  제>']);
  assert.deepEqual(flat[2][0], ['<본조신설>']);
  assert.deepEqual(flat[3][0], ['제3조(적용범위) ① (생 략)', ' 1. (생 략)', ' _2. 위촉연구원_', ' <신  설>', '② (생 략)']);
  assert.deepEqual(flat[3][1], ['제3조(적용범위) ① (현행과 같음)', ' 1. (현행과 같음)', ' <삭  제>', ' _3. 학생연구원_', '② (현행과 같음)']);
  const noHyphen = O.comparisonRows(ra, rb, cmp.changes, { ...opt, makeHyphen: false });
  assert.equal(runsText(noHyphen[4].right[0]), '제4조(위원회) 위원회는 위원장을 포함한 _9_명 이내로 구성한다.');
});

test('개정원문 태그: 넣기와 다시 실행해도 그대로', async () => {
  const { b, pb, rb, ra, cmp } = await load();
  O.applyTags(b, pb, rb, cmp.changes, opt);
  const saved = await b.save();
  const again = await HwpxDoc.open(saved);
  const texts = again.paragraphs().map((p) => p.text);
  assert.ok(texts.includes('개정 2025. 12. 11.'));
  assert.ok(texts.includes('제1조(목적) 이 규정은 연구윤리 확립에 공헌함을 목적으로 한다. <개정 2025. 12. 11.>'));
  assert.ok(texts.includes('제2조 삭제<2025. 12. 11.>'));
  assert.equal(texts[texts.indexOf('제2조의2(연구부정행위) 연구부정행위란 위조, 변조, 표절을 말한다.') + 1], '[본조신설 2025. 12. 11.]');
  assert.ok(texts.includes('2. 삭제<2025. 12. 11.>'));
  assert.ok(texts.includes('제3조(적용범위) ① 이 규정은 다음 각 호의 사람에게 적용한다. <개정 2025. 12. 11.>')); // 항 기준 태그
  assert.ok(texts.includes('② 그 밖의 사항은 원장이 정한다. <개정 2020. 7. 24.>')); // 안 바뀐 곳은 그대로

  const pd = again.paragraphs(); const rd = parseRule(pd);
  const cmp2 = compareRules(ra, rd);
  assert.equal(cmp2.changes.length, cmp.changes.length);
  assert.deepEqual(O.applyTags(again, pd, rd, cmp2.changes, opt), []);
});

test('태그 이어 붙이기·호 단위 태그(HANG_BASE 끔)', async () => {
  const cur = ['규정', '제1조(목적) 가 <개정 2020. 7. 24.>', '제2조(정의) ① 다음과 같다.', '1. 사과', '2. 배'];
  const rev = ['규정', '제1조(목적) 나 <개정 2020. 7. 24.>', '제2조(정의) ① 다음과 같다.', '1. 사과', '2. 귤'];
  const a = await makeDoc(cur); const b = await makeDoc(rev);
  const pa = a.paragraphs(); const pb = b.paragraphs();
  const ra = parseRule(pa); const rb = parseRule(pb);
  const cmp = compareRules(ra, rb);
  O.applyTags(b, pb, rb, cmp.changes, { ...opt, hangBase: false });
  const texts = b.paragraphs().map((p) => p.text);
  assert.ok(texts.includes('제1조(목적) 나 <개정 2020. 7. 24., 2025. 12. 11.>'));
  assert.ok(texts.includes('2. 귤 <개정 2025. 12. 11.>'));
});

test('용어 누락 점검과 번호 밀림 경고', async () => {
  const cur = ['규정', '제1조(목적) 직원의 복무를 정한다.', '제2조(의무) 직원은 성실하여야 한다.', '제3조(기타) 기타 사항은 원장이 정한다.'];
  const rev = ['규정', '제1조(목적) 임직원의 복무를 정한다.', '제2조(의무) 직원은 성실하여야 한다.', '제3조(신규) 새 조문이다.', '제4조(기타) 기타 사항은 원장이 정한다.'];
  const ra = parseRule((await makeDoc(cur)).paragraphs());
  const rb = parseRule((await makeDoc(rev)).paragraphs());
  const cmp = compareRules(ra, rb);
  const t = cmp.terms.find((x) => x.from === '직원');
  assert.equal(t.to, '임직원');
  assert.deepEqual(t.remaining.map((r) => r.loc), ['제2조']);
  assert.ok(cmp.terms.every((x) => !/\s/.test(x.from)));
  assert.match(cmp.warnings.join('\n'), /가지번호/);
});

test('산출물 문서 만들기(대비표·개정문·의결안)', async () => {
  const { ra, rb, pa, pb, cmp } = await load();
  const docs = [
    buildDocument(O.comparisonBlocks(rb.title, O.comparisonRows(ra, rb, cmp.changes, opt)), { landscape: true }),
    buildDocument(O.amendmentBlocks(O.amendmentLines(ra, rb, cmp.changes, pa, pb, opt))),
    buildDocument(O.reasonBlocks({ title: rb.title, revisionDate: opt.revisionDate, reason: '○ 용어 정비', mainPoints: O.summarize(cmp.changes) })),
  ];
  for (const d of docs) {
    const back = await HwpxDoc.open(await d.save());
    assert.ok(back.paragraphs().length > 1);
  }
});

test('pipeline: 파일 두 개 → 산출물 네 개', async () => {
  const { analyze, produce, bundle } = await import('../src/pipeline.js');
  const a = await (await makeDoc(CURRENT)).save();
  const b = await (await makeDoc(REVISED)).save();
  const st = await analyze(a, b);
  assert.equal(st.changes.length, 6);
  const files = await produce(st, opt, { reason: '○ 용어 정비' });
  assert.deepEqual(files.map((f) => f.name), [
    '연구윤리 규정(20251211)_규정원본.hwpx', '연구윤리 규정(20251211)_신구대비표.hwpx',
    '연구윤리 규정(20251211)_일부개정.hwpx', '연구윤리 규정(20251211)_개정이유.hwpx',
  ]);
  // 원본 바이트는 그대로(두 번 만들어도 같은 결과)
  const again = await produce(st, opt, { only: ['tagged'] });
  assert.deepEqual(again[0].log, files[0].log);
  const z = await readZip(await bundle(files));
  assert.equal(z.length, 4);
});

test('개정문: 짧은 글의 한 낱말 바꿈은 “… 중”으로', async () => {
  const cur = ['규정', '제1조(목적) ① 다음과 같다.', '1. 연구원의 직원'];
  const rev = ['규정', '제1조(목적) ① 다음과 같다.', '1. 연구원의 임직원'];
  const a = await makeDoc(cur); const b = await makeDoc(rev);
  const pa = a.paragraphs(); const pb = b.paragraphs();
  const ra = parseRule(pa); const rb = parseRule(pb);
  const lines = O.amendmentLines(ra, rb, compareRules(ra, rb).changes, pa, pb, opt).map((l) => l.text);
  assert.ok(lines.includes('제1조제1항제1호 중 “직원”을 “임직원”으로 한다.'), lines.join('\n'));
});
