import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT, REVISED, makeDoc } from './fixtures.js';
import { HwpxDoc, HwpBinaryError, buildDocument, paraText } from '../src/hwpx.js';
import { readZip, writeZip } from '../src/zip.js';
import { serialize, walk, attr, kids } from '../src/xml.js';
import { parseRule } from '../src/rule.js';
import { compareRules } from '../src/compare.js';
import { tag, mergeTrailingTag, hasTagForDate, stripTags, isDeletedText } from '../src/tags.js';
import * as O from '../src/outputs.js';
import { analyze, produce } from '../src/pipeline.js';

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

test('신구조문대비표: 결재 문서와 같은 모양(한 항목이 한 줄, 2열)', async () => {
  const { ra, rb, cmp } = await load();
  const rows = O.comparisonRows(ra, rb, cmp.changes, opt);
  const flat = rows.map((r) => [r.left.map(runsText), r.right.map(runsText)]);
  assert.deepEqual(flat, [
    [['제1조(목적) 이 규정은 연구윤리 확립에 _기여함을_ 목적으로 한다.'], ['제1조(목적) － －－－ －－－－ －－－ _공헌함을_ －－－－ －－.']],
    [['_제2조(정의) 이 규정에서 "연구자"란 연구원의 직원을 말한다._'], ['<삭  제>']],
    [['<본조신설>'], ['제2조의2(연구부정행위) 연구부정행위란 위조, 변조, 표절을 말한다.']],
    [['제3조(적용범위) ①  (생 략)'], ['제3조(적용범위) ①  (현행과 같음)']],
    [['1. (생 략)'], ['1. (현행과 같음)']],
    [['_2. 위촉연구원_'], ['<삭  제>']],
    [['<신  설>'], ['3. 학생연구원']],
    [['② (생 략)'], ['② (현행과 같음)']],
    [['제4조(위원회) 위원회는 위원장을 포함한 _7명_ 이내로 구성한다.'], ['제4조(위원회) －－－－ －－－－ －－－ _9명_ －－－ －－－－.']],
  ]);
  const noHyphen = O.comparisonRows(ra, rb, cmp.changes, { ...opt, makeHyphen: false });
  assert.equal(runsText(noHyphen[8].right[0]), '제4조(위원회) 위원회는 위원장을 포함한 _9명_ 이내로 구성한다.');
});

test('신구조문대비표: 줄표·밑줄 규칙', async () => {
  // 한글·전각은 －, 반각(숫자·영문·괄호·쉼표)은 -, 띄어쓰기와 마침표는 그대로
  assert.equal(O.hyphen('제10조(가) A, 3. ‘나’'), '－--－-－- -- -. －－－');
  const t = (a, b) => {
    const d = O.tokenDiff(a, b);
    const side = (op) => d.filter((x) => x.op === '=' || x.op === op).map((x) => (x.op === '=' ? x.t : `[${x.t}]`)).join('').replace(/\]\[/g, '');
    return [side('-'), side('+')];
  };
  // 서식 번호 바꾸기: 첫 띄어쓰기는 같은 것으로, 나머지는 한 덩어리로
  assert.deepEqual(t('내용이 포함된‘방침’(별표 제1호 서식)을 수립한다.', '내용이 포함된‘방침’(별지서식 제1호)을 수립한다.'),
    ['내용이 [포함된‘방침’(별표] [제1호 서식)을] 수립한다.', '내용이 [포함된‘방침’(별지서식] [제1호)을] 수립한다.']);
  assert.deepEqual(t('요구서(별표 제8호 서식) 및 청구서를 받은 날', '요구서(별지서식 제8호) 및 청구서를 받은 날'),
    ['[요구서(별표] [제8호 서식)] 및 청구서를 받은 날', '[요구서(별지서식] [제8호)] 및 청구서를 받은 날']);
  // 끼워 넣기만 있으면 앞뒤 낱말까지 밑줄(현행 열에도 표시가 남도록)
  assert.deepEqual(t('부서별 책임자는 개인정보 정지하도록', '부서별 책임자는 정보주체로부터 개인정보 정지하도록'),
    ['부서별 [책임자는 개인정보] 정지하도록', '부서별 [책임자는 정보주체로부터 개인정보] 정지하도록']);
});

test('신구조문대비표: 범위 묶기·제목 개정·조에 붙은 첫 항', async () => {
  const cur = ['시험 규정', '제1조(목적) 이 규정은 시험을 정한다.', '제2조(처리정지) ① 정보주체는 공개된 파일의 처리정지를 요구할 수 있다.',
    '1. 가', '2. 나', '3. 다', '② 둘째 항', '③ 셋째 항', '④ 넷째 항', '제3조(조치) 다음 조치를 한다.', '1. 하나', '2. 둘', '3. 셋'];
  const rev = ['시험 규정', '제1조(목적) 이 규정은 시험을 정한다.', '제2조(처리정지 등) ① 정보주체는 등록 대상이 되는 파일의 처리정지를 요구할 수 있다.',
    '1. 가', '2. 나', '3. 다', '② 둘째 항', '③ 셋째 항', '④ 넷째 항', '제3조(조치) 다음 조치를 한다.', '1. 하나', '2. 둘', '3. 셋', '4. 넷'];
  const a = await makeDoc(cur); const b = await makeDoc(rev);
  const ra = parseRule(a.paragraphs()); const rb = parseRule(b.paragraphs());
  const rows = O.comparisonRows(ra, rb, compareRules(ra, rb).changes, opt);
  const flat = rows.map((r) => [r.left.map(runsText), r.right.map(runsText)]);
  assert.deepEqual(flat, [
    [['제2조_(처리정지)_ ① 정보주체는 _공개된_ 파일의 처리정지를 요구할 수 있다.'], ['제2조_(처리정지 등)_ ① －－－－－ _등록 대상이 되는_ －－－ －－－－－ －－－ － －－.']],
    [['1.~3. (생 략)'], ['1.~3. (현행과 같음)']],
    [['②~④ (생 략)'], ['②~④ (현행과 같음)']],
    [['제3조(조치)  (생 략)'], ['제3조(조치)  (현행과 같음)']],
    [['1.~3. (생 략)'], ['1.~3. (현행과 같음)']],
    [['<신  설>'], ['4. 넷']],
  ]);
  // 표: 2열, 머리줄 굵게, 맑은 고딕
  const doc = buildDocument(O.comparisonBlocks(rb.title, rows), { margin: O.COMPARE_STYLE.margin });
  const xml = serialize(doc.xml('Contents/header.xml'));
  assert.match(xml, /face="맑은 고딕"/);
  const sec = serialize(doc.sectionRoot('Contents/section0.xml'));
  assert.match(sec, /colCnt="3"/);
  assert.match(sec, /treatAsChar="0"/); // 글자처럼 취급 해제 → 쪽이 넘어가면 셀 단위로 나뉨
  assert.match(sec, /pageBreak="CELL"/);
  for (const h of ['조문', '변경 전', '변경 후']) assert.ok(sec.includes(`<hp:t>${h}</hp:t>`));
  // 같은 조의 줄은 조문 칸을 세로로 합친다: 제2조 3줄, 제3조 3줄
  assert.deepEqual([...sec.matchAll(/rowSpan="(\d+)"/g)].map((m) => m[1]).filter((n) => n !== '1'), ['3', '3']);
  assert.ok(sec.includes('<hp:t>(처리정지 등)</hp:t>'));
  assert.doesNotMatch(sec, /비 고/);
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
    buildDocument(O.comparisonBlocks(rb.title, O.comparisonRows(ra, rb, cmp.changes, opt)), { margin: O.COMPARE_STYLE.margin }),
    buildDocument(O.amendmentBlocks(O.amendmentLines(ra, rb, cmp.changes, pa, pb, opt))),
    buildDocument(O.reasonBlocks({ title: rb.title, revisionDate: opt.revisionDate, reason: '○ 용어 정비', mainPoints: O.summarize(cmp.changes) })),
  ];
  for (const d of docs) {
    const back = await HwpxDoc.open(await d.save());
    assert.ok(back.paragraphs().length > 1);
  }
});

test('pipeline: 파일 두 개 → 산출물 다섯 개', async () => {
  const { analyze, produce, bundle } = await import('../src/pipeline.js');
  const a = await (await makeDoc(CURRENT)).save();
  const b = await (await makeDoc(REVISED)).save();
  const st = await analyze(a, b);
  assert.equal(st.changes.length, 6);
  const files = await produce(st, opt, { reason: '○ 용어 정비' });
  assert.deepEqual(files.map((f) => f.name), [
    '연구윤리 규정(20251211)_결재문서.hwpx', '연구윤리 규정(20251211)_규정원본.hwpx', '연구윤리 규정(20251211)_신구대비표.hwpx',
    '연구윤리 규정(20251211)_일부개정.hwpx', '연구윤리 규정(20251211)_개정이유.hwpx',
  ]);
  // 원본 바이트는 그대로(두 번 만들어도 같은 결과)
  const tagged = files.find((f) => f.id === 'tagged');
  const again = await produce(st, opt, { only: ['tagged'] });
  assert.deepEqual(again[0].log, tagged.log);
  const z = await readZip(await bundle(files));
  assert.equal(z.length, 5);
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

test('결재용 태그: 날짜 없는 파란 태그 → 결재 뒤 날짜 넣기', async () => {
  const { analyze, produce } = await import('../src/pipeline.js');
  const a = await (await makeDoc(CURRENT)).save();
  const st = await analyze(a, await (await makeDoc(REVISED)).save());
  const [d] = await produce(st, { tagStyle: 2 }, { only: ['tagged'] });
  assert.match(d.name, /\(결재용\)_개정안전문\.hwpx$/);
  const doc = await HwpxDoc.open(d.bytes);
  const texts = doc.paragraphs().map((p) => p.text);
  assert.ok(texts.includes('제1조(목적) 이 규정은 연구윤리 확립에 공헌함을 목적으로 한다. <개정>'));
  assert.ok(texts.includes('[본조신설]'));
  assert.ok(texts.includes('2. <삭제>'));
  assert.ok(texts.some((t) => /^개정 \d{4}\. \d{1,2}\. 00\.$/.test(t)));
  // 바뀐 낱말만 파란 글씨
  const blue = new Set();
  for (const n of walk(doc.header)) if (n.type === 'el' && n.name === 'hh:charPr' && attr(n, 'textColor') === '#0000FF') blue.add(attr(n, 'id'));
  const p1 = doc.paragraphs().find((p) => p.text.startsWith('제1조')).p;
  const blueText = kids(p1, 'hp:run').filter((r) => blue.has(attr(r, 'charPrIDRef'))).map((r) => paraText({ children: [r] })).join('|');
  assert.equal(blueText, '공헌함| <개정>');
  // 다시 넣어도 그대로, 날짜를 넣으면 태그에 날짜가 들어감
  const st2 = await analyze(a, d.bytes);
  assert.equal(st2.changes.length, st.changes.length);
  assert.deepEqual((await produce(st2, { tagStyle: 2 }, { only: ['tagged'] }))[0].log, []);
  const [f] = await produce(st2, opt, { only: ['tagged'] });
  const final = (await HwpxDoc.open(f.bytes)).paragraphs().map((p) => p.text);
  assert.ok(final.includes('제1조(목적) 이 규정은 연구윤리 확립에 공헌함을 목적으로 한다. <개정 2025. 12. 11.>'));
  assert.ok(final.includes('[본조신설 2025. 12. 11.]'));
  assert.ok(final.includes('2. 삭제<2025. 12. 11.>'));
  assert.ok(final.includes('개정 2025. 12. 11.'));
  assert.ok(!final.some((t) => /<개정>|\[본조신설\]|<삭제>|\. 00\./.test(t)));
});

test('결재 문서: 개정이유·요약·대비표·붙임', async () => {
  const { ra, rb, cmp } = await load();
  const blocks = O.approvalBlocks({ title: rb.title, reason: '법 개정 반영\n- 위원 수 조정', changes: cmp.changes, rows: O.comparisonRows(ra, rb, cmp.changes, opt) });
  const texts = blocks.filter((b) => b.type === 'p').map((b) => b.runs.map((r) => r.text).join(''));
  assert.deepEqual(texts.filter((t) => t.startsWith('□')), ['□ 개정이유', '□ 개정 주요내용 요약', '□ 신 ․ 구조문 대비표', '□ 붙임 : 연구윤리 규정 일부개정(안) 전문 1부. 끝.']);
  assert.ok(texts.includes('  ㅇ 법 개정 반영'));
  assert.ok(texts.includes('    - 위원 수 조정'));
  const sum = O.summaryRows(cmp.changes);
  assert.deepEqual(sum.map((g) => g.kind), ['신설', '개정', '삭제']);
  assert.deepEqual(sum[0].lines, ['◦ 제2조의2(연구부정행위) 신설']);
  assert.deepEqual(sum[2].lines, ['◦ 제2조(정의) 삭제']);
  await buildDocument(blocks, { margin: O.COMPARE_STYLE.margin }).save();
});

test('결재용 색칠: 바뀐 어구만, 지운 글은 표시 없음, 많이 바뀐 항은 전체', async () => {
  const t = '내용이 포함된‘방침’(별지서식 제1호)을 수립';
  assert.equal(t.slice(...O.snap(t, t.indexOf('지서식'), t.indexOf('제1') + 2)), '(별지서식 제1호)');
  const cur = ['시험 규정', '제1조(목적) 이 규정은 내용이 포함된‘방침’(별표 제1호 서식)을 수립하여야 한다.', '제2조(위원) 위원은 원장이 지체 없이 위촉한다.',
    '제3조(처리) 정보주체는 공개된 파일의 처리정지를 요구할 수 있다.'];
  const rev = ['시험 규정', '제1조(목적) 이 규정은 내용이 포함된‘방침’(별지서식 제1호)을 수립하여야 한다.', '제2조(위원) 위원은 원장이 위촉한다.',
    '제3조(처리) 정보주체는 등록 대상이 되는 파일의 처리의 정지를 요구하거나 동의를 철회할 수 있다.'];
  const { analyze, produce } = await import('../src/pipeline.js');
  const st = await analyze(await (await makeDoc(cur)).save(), await (await makeDoc(rev)).save());
  const [d] = await produce(st, { tagStyle: 2, addHistory: false, addAddenda: false }, { only: ['tagged'] });
  const doc = await HwpxDoc.open(d.bytes);
  const blue = new Set();
  for (const n of walk(doc.header)) if (n.type === 'el' && n.name === 'hh:charPr' && attr(n, 'textColor') === '#0000FF') blue.add(attr(n, 'id'));
  const marked = doc.paragraphs().slice(1).map((p) => kids(p.p, 'hp:run').map((r) => { const x = paraText({ children: [r] }); return blue.has(attr(r, 'charPrIDRef')) ? `{${x}}` : x; }).join(''));
  assert.deepEqual(marked, [
    '제1조(목적) 이 규정은 내용이 포함된‘방침’{(별지서식 제1호)}을 수립하여야 한다.{ <개정>}',
    '제2조(위원) 위원은 원장이 위촉한다.{ <개정>}',
    '제3조(처리) {정보주체는 등록 대상이 되는 파일의 처리의 정지를 요구하거나 동의를 철회할 수 있다.}{ <개정>}',
  ]);
});

test('태그만 붙은 곳은 바뀐 것이 아님(대비표에 안 나옴)', async () => {
  const cur = ['시험 규정', '제1조(목적) 이 규정은 시험을 정한다.', '제2조(정의) ① 첫째 항이다. (신설2016.7.11.)', '② 둘째 항이다.',
    '제3조(위원) 위원은 7명으로 한다.', '제4조(기타) 기타 사항은 따로 정한다.', '제5조(옛조) 옛 내용이다.'];
  const rev = ['시험 규정', '제1조(목적) 이 규정은 시험을 정한다. <개정 2025. 9. 11.>', '제2조(정의) ① 첫째 항이다. (신설2016.7.11.)(개정2017.12.1.)', '② 둘째 항을 고쳤다. 〈개정 2025. 9. 11.〉',
    '제3조(위원) 위원은 7명으로 한다. (개정 2015.4.20 ., 2025. 9. 11.)', '[제목개정 2025. 9. 11.]', '제4조(기타) 기타 사항은 따로 정한다.', '[제3조에서 이동 <2025. 9. 11.>]', '제5조(옛조) (삭제 2025. 9. 11.)'];
  const a = await makeDoc(cur); const b = await makeDoc(rev);
  const ra = parseRule(a.paragraphs()); const rb = parseRule(b.paragraphs());
  const { changes } = compareRules(ra, rb);
  assert.deepEqual(changes.map((c) => `${c.kind} ${c.loc}`), ['개정 제2조제2항', '삭제 제5조']);
  const flat = O.comparisonRows(ra, rb, changes, opt).map((r) => [r.left.map(runsText), r.right.map(runsText)]);
  assert.deepEqual(flat, [
    [['제2조(정의) ①  (생 략)'], ['제2조(정의) ①  (현행과 같음)']],
    [['② 둘째 _항이다._'], ['② －－ _항을 고쳤다._']],
    [['_제5조(옛조) 옛 내용이다._'], ['<삭  제>']],
  ]);
});

test('변경 내역 글자 비교: 바뀐 글 사이에 우연히 같은 낱글자를 남기지 않는다', () => {
  const d = O.charDiff('말하며, 이하는 수의견적, 초과는 소액수의견적으로 구분한다.', '말하며, 다음 각 목의 경우를 포함한다.');
  assert.deepEqual(d, [
    { op: '=', text: '말하며, ' },
    { op: '-', text: '이하는 수의견적, 초과는 소액수의견적으로 구분' },
    { op: '+', text: '다음 각 목의 경우를 포함' },
    { op: '=', text: '한다.' },
  ]);
  assert.deepEqual(O.charDiff('계약자를 받아', '계약상대자를 제출받아'), [
    { op: '=', text: '계약' }, { op: '+', text: '상대' }, { op: '=', text: '자를 ' }, { op: '+', text: '제출' }, { op: '=', text: '받아' },
  ]);
});

test('띄어쓰기·쉼표가 섞인 괄호 태그에 날짜만 더한 것은 바뀐 것으로 보지 않는다', async () => {
  const h = '제3조(정의) 용어의 정의는 다음과 같다.(개정 2020.09.10. 2021.11.14. 2022.12.06., 2025. 12. 9.)';
  assert.equal(stripTags(h), '제3조(정의) 용어의 정의는 다음과 같다.');
  const base = ['지침', '제정 2015. 3. 1.', '제1조(목적) 목적이다.'];
  const tail = ['부      칙', '이 지침은 2015년 3월 1일부터 시행한다.'];
  const a = parseRule((await makeDoc([...base, h, '1. 가를 말한다.', '2. 나를 말한다.', ...tail])).paragraphs());
  const b = parseRule((await makeDoc([...base, h.replace('9.)', '9., 2026. 12. 15.)'), '1. 가를 말한다.', '2. 다를 말한다.', ...tail])).paragraphs());
  const c = compareRules(a, b).changes;
  assert.deepEqual(c.map((x) => x.loc), ['제3조제2호']);
  const rows = O.comparisonRows(a, b, c, {});
  assert.equal(rows[0].left[0].runs.map((r) => r.text).join(''), '제3조(정의)  (생 략)');
  assert.equal(rows[0].right[0].runs.map((r) => r.text).join(''), '제3조(정의)  (현행과 같음)');
});

const withAddenda = async (cur, rev, options) => {
  const front = ['지침', '제정 2015. 3. 1.', '제1조(목적) 가를 말한다.'];
  const [cb, rb] = await Promise.all([cur, rev].map(async (x) => (await makeDoc([...front, ...x])).save()));
  const state = await analyze(cb, rb);
  const [f] = await produce(state, options, { only: ['tagged'] });
  const texts = (await HwpxDoc.open(f.bytes)).paragraphs().map((p) => p.text);
  const amend = O.amendmentLines(state.cur.rule, state.rev.rule, state.changes, state.cur.paras, state.rev.paras, options).filter((l) => l.kind === 'addenda').map((l) => l.text);
  return { f, cb, texts: texts.slice(texts.findIndex((t) => /^\s*부\s*칙/.test(t))), amend };
};
const OLD = (d) => [`부     칙(${d})`, '①(시행일) 이 지침은 원장의 승인을 얻은 날로부터 시행한다.', '②(경과조치) 이 지침 시행 전에 시행한 사항은 이 지침에 의한 것으로 본다.', ''];

test('부칙 자동 추가: 직전 부칙 모양을 따라 별표 앞에 넣고, 결재용은 결재 뒤 날짜를 채운다', async () => {
  const base = [...OLD('2023. 4. 25'), ...OLD('2025. 9. 11'), '[별표 1] 기준표'];
  const o = { revisionDate: null, tagStyle: 2 };
  const draft = await withAddenda(base, base, o);
  assert.match(draft.texts[8], /^부     칙\(\d{4}\. \d{1,2}\. 00\)$/);
  assert.deepEqual(draft.texts.slice(9), [...OLD('')].slice(1).concat('[별표 1] 기준표'));
  assert.deepEqual(draft.amend, OLD('').slice(1, 3));
  // 결재용 파일을 다시 넣으면 부칙을 또 넣지 않고 날짜만 채운다
  const state = await analyze(draft.cb, draft.f.bytes);
  const [f] = await produce(state, { revisionDate: '2026-12-23', tagStyle: 0 }, { only: ['tagged'] });
  const t = (await HwpxDoc.open(f.bytes)).paragraphs().map((p) => p.text).filter((x) => /^부/.test(x));
  assert.deepEqual(O.freshAddenda(state.rev.rule, state.rev.rule).length, 1); // 00일 부칙은 결재 전 새 부칙
  assert.deepEqual(t, ['부     칙(2023. 4. 25)', '부     칙(2025. 9. 11)', '부     칙(2026. 12. 23)']);
});

test('부칙 자동 추가: 시행일, 그 개정에만 맞는 경과조치, 새 부칙이 이미 있을 때, 끔', async () => {
  const o = { revisionDate: '2026-12-23', enforceDate: '2027-01-01', docKind: '지침' };
  const base = ['부      칙', '이 지침은 2015년 3월 1일부터 시행한다.'];
  assert.deepEqual((await withAddenda(base, base, o)).texts, [...base, '부      칙', '이 지침은 2027년 1월 1일부터 시행한다.']);
  assert.deepEqual((await withAddenda(base, base, { ...o, enforceDate: null })).amend, ['이 지침은 공포한 날부터 시행한다.']);
  // 되풀이되지 않는 경과조치는 베끼지 않는다
  const once = ['부칙 <제12호, 2020. 1. 1.>', '제1조(시행일) 이 지침은 승인한 날부터 시행한다.', '제2조(경과조치) 당시 위원의 임기는 종전에 따른다.'];
  assert.deepEqual((await withAddenda(once, once, { ...o, enforceDate: null })).texts.slice(3), ['부칙 <2026. 12. 23.>', '이 지침은 승인한 날부터 시행한다.']);
  // 제목이 "부칙"뿐이어도 늘어난 부칙을 새 부칙으로 알아본다
  const mine = [...base, '부      칙', '이 지침은 2027년 3월 1일부터 시행한다.'];
  const r = await withAddenda(base, mine, o);
  assert.deepEqual(r.texts, mine);
  assert.deepEqual(r.amend, ['이 지침은 2027년 3월 1일부터 시행한다.']);
  assert.deepEqual((await withAddenda(base, base, { ...o, addAddenda: false })).texts, base);
  // 부칙이 없던 규정은 마지막 조 뒤(별표 앞)에
  assert.deepEqual((await withAddenda(['[별표 1] 표'], ['[별표 1] 표'], o)).texts, ['부      칙', '이 지침은 2027년 1월 1일부터 시행한다.', '[별표 1] 표']);
});

// ---------------------------------------------------------------- 코드 점검에서 찾은 결함(되살아나지 않게)
async function revise(cur, rev, options) {
  const wrap = (l) => ['시험 규정', '제정 2015. 3. 1.', ...l, '부칙 <2015. 3. 1.>', '이 규정은 공포한 날부터 시행한다.'];
  const save = async (x) => (Array.isArray(x) ? (await makeDoc(wrap(x))).save() : x.save());
  const state = await analyze(await save(cur), await save(rev));
  const [f] = await produce(state, options, { only: ['tagged'] });
  return {
    state,
    log: f.log,
    text: (await HwpxDoc.open(f.bytes)).paragraphs().map((p) => p.text),
    amend: O.amendmentLines(state.cur.rule, state.rev.rule, state.changes, state.cur.paras, state.rev.paras, options).filter((l) => l.kind === 'line').map((l) => l.text),
  };
}
const ON = { revisionDate: '2026-12-23' };

test('개정문: 같은 낱말이 여러 번 나올 때 바뀌는 곳만 가리킨다', async () => {
  const one = async (a, b) => (await revise([`제1조(가) ${a}`], [`제1조(가) ${b}`], ON)).amend;
  assert.deepEqual(await one('위원은 원장이 정하고 간사는 원장이 정하며 회의는 원장이 연다.', '위원은 원장이 정하고 간사는 부원장이 정하며 회의는 원장이 연다.'),
    ['제1조 중 “간사는 원장이”를 “간사는 부원장이”로 한다.']);
  assert.deepEqual(await one('위원은 직원이 되고 간사는 직원이 되며 그 밖의 사항은 따로 정한다.', '위원은 임직원이 되고 간사는 임직원이 되며 그 밖의 사항은 따로 정한다.'),
    ['제1조 중 “직원이”를 각각 “임직원이”로 한다.']);
  assert.deepEqual(await one('위원회는 위원으로 구성하며 위원은 원장이 위촉한다.', '위원회는 위원으로 구성하며 위원은 원장이 지체 없이 위촉한다.'),
    ['제1조 중 “원장이”를 “원장이 지체 없이”로 한다.']);
});

test('개정문: 문구를 현행에 그대로 적용하면 개정안이 된다(무작위)', () => {
  let seed = 11; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const V = ['위원', '위원은', '위원회', '원장이', '부원장이', '간사', '한다.', '및', '제3조', '그'];
  const word = () => V[rnd(V.length)];
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  let checked = 0;
  for (let k = 0; k < 5000; k++) {
    const a = Array.from({ length: 3 + rnd(14) }, word); const b = [...a];
    for (let j = 0; j <= rnd(3); j++) { const op = rnd(3); const i = rnd(b.length); if (op === 0) b.splice(i, 0, word()); else if (op === 1 && b.length > 1) b.splice(i, 1); else b[i] = word(); }
    const [x, y] = [a.join(' '), b.join(' ')];
    const plan = x === y ? null : O.amendmentPlan(x, y);
    if (!plan) continue;
    const hits = [];
    for (const p of plan) {
      const at = []; for (let i = x.indexOf(p.A); i >= 0; i = x.indexOf(p.A, i + 1)) at.push(i);
      assert.equal(at.length > 1, p.all, JSON.stringify({ x, y, plan }));
      for (const i of at) hits.push([i, i + p.A.length, p.B]);
    }
    let out = ''; let e = 0;
    for (const [s, t, B] of hits.sort((m, n) => m[0] - n[0])) { assert.ok(s >= e); out += x.slice(e, s) + B; e = t; }
    assert.equal(squash(out + x.slice(e)), squash(y), JSON.stringify({ x, y, plan }));
    checked++;
  }
  assert.ok(checked > 4000);
});

test('태그 날짜: 앞부분만 같은 날짜·본문 속 날짜를 같은 태그로 보지 않는다', async () => {
  assert.ok(!hasTagForDate('가 <개정 2026. 1. 15.>', '2026-01-01'));
  assert.ok(!hasTagForDate('2026. 1. 1. 현재 직원', '2026-01-01'));
  assert.ok(hasTagForDate('가(개정 2020.1.1., 2026.01.01.)', '2026-01-01'));
  assert.ok(hasTagForDate('제2조 삭제<2026. 1. 1.>', '2026-01-01'));
  const r = await revise(['제1조(가) 3명 <개정 2025. 1. 15.>'], ['제1조(가) 5명 <개정 2025. 1. 15.>'], { revisionDate: '2025-01-01' });
  assert.ok(r.text.includes('제1조(가) 5명 <개정 2025. 1. 15., 2025. 1. 1.>'));
});

test('태그 이어 붙이기: 괄호·전각·띄어쓰기 나열, 나뉜 run, 결재용 태그의 날짜 채우기', async () => {
  const to = (s) => mergeTrailingTag(s, '개정', '2026-12-23')?.to;
  assert.equal(to('가.(개정 2020. 7. 24.)'), '(개정 2020. 7. 24., 2026. 12. 23.)');
  assert.equal(to('가.(신설2015.4.20.)'), '(신설2015.4.20., 개정 2026. 12. 23.)');
  assert.equal(to('가. 〈개정 2020.1.1. 2021.1.1.〉'), '〈개정 2020.1.1. 2021.1.1., 2026. 12. 23.〉');
  assert.equal(to('가. (개정 2020. 7. 24.>'), undefined);
  const split = (...runs) => buildDocument(['시험 규정', null].map((t) => ({ type: 'p', runs: t ? [{ text: t }] : runs.map((x, i) => ({ text: x, style: i % 2 ? 'b' : undefined })) })));
  let r = await revise(['제1조(가) 3명 <개정 2020. 7. 24.>'], split('제1조(가) 5명 ', '<개정 2020. ', '7. 24.>'), ON);
  assert.equal(r.text[1], '제1조(가) 5명 <개정 2020. 7. 24., 2026. 12. 23.>');
  r = await revise(['제1조(가) 3명(개정 2020. 7. 24.)'], split('제1조(가) 5명(개정 2020. 7. 24.) ', '<개', '정>'), ON);
  assert.equal(r.text[1], '제1조(가) 5명(개정 2020. 7. 24., 2026. 12. 23.)');
  // 본문에 인용된 태그 글자는 그대로
  r = await revise(['제1조(가) “<삭제>”로 표시한다.'], ['제1조(가) “<삭제>”로 표시한다.'], ON);
  assert.ok(r.text.includes('제1조(가) “<삭제>”로 표시한다.'));
});

test('같은 번호가 겹치면 나온 순서대로 맞대고 알린다', async () => {
  const r = await revise(['제1조(가) 하나.', '제2조(나) 둘.', '제2조(다) 셋.', '제2조의2(라) 넷.'], ['제1조(가) 하나.', '제2조(나) 둘을 고침.', '제2조(다) 셋.', '제2조의2(라) 넷.'], ON);
  assert.deepEqual(r.state.changes.map((c) => `${c.kind} ${c.loc}`), ['개정 제2조']);
  assert.match(r.state.warnings.join('\n'), /개정안에 같은 번호가 두 번 이상 나옵니다: 제2조\./);
  assert.ok(r.text.includes('제2조(나) 둘을 고침. <개정 2026. 12. 23.>'));
  assert.equal(O.comparisonRows(r.state.cur.rule, r.state.rev.rule, r.state.changes, ON).length, 1);
});

test('첫 조가 통째로 빠져도 삭제 표시를 되살린다', async () => {
  const r = await revise(['제1장 총칙', '제1조(가) 하나.', '제2조(나) 둘.'], ['제1장 총칙', '제2조(나) 둘.'], ON);
  assert.deepEqual(r.text.slice(3, 6), ['제1장 총칙', '제1조 삭제<2026. 12. 23.>', '제2조(나) 둘.']);
});

test('비교하지 않는 표·별표가 바뀌면 경고한다', async () => {
  const doc = async (cell, form) => buildDocument([...['시험 규정', '제1조(가) 다음 표와 같다.'].map((t) => ({ type: 'p', runs: [{ text: t }] })),
    { type: 'table', widths: [1], rows: [[{ runs: [{ text: cell }] }]] }, { type: 'p', runs: [{ text: '[별표 1] 기준' }] }, { type: 'table', widths: [1], rows: [[{ runs: [{ text: form }] }]] }]).save();
  const warn = async (a, b) => (await analyze(await doc(...a), await doc(...b))).warnings;
  assert.deepEqual(await warn(['3명', '가'], ['3명', '가']), []);
  assert.match((await warn(['3명', '가'], ['5명', '가'])).join(), /^조문에 딸린 표가 바뀌었습니다: 제1조\./);
  assert.match((await warn(['3명', '가'], ['3명', '나'])).join(), /^별표·서식이 바뀌었습니다: \[별표 1\] 기준\./);
});

test('결재용을 다시 만들어도 00일 연혁을 또 넣지 않고, 결재 뒤 날짜로 바꾼다', async () => {
  const wrap = (h) => ['시험 규정', '제정 2015. 3. 1.', ...h, '제1조(가) 하나.', '부칙 <2015. 3. 1.>', '이 규정은 공포한 날부터 시행한다.'];
  const state = await analyze(await (await makeDoc(wrap([]))).save(), await (await makeDoc(wrap(['개정 2020. 3. 00']))).save());
  const hist = async (o) => { const [f] = await produce(state, o, { only: ['tagged'] }); return (await HwpxDoc.open(f.bytes)).paragraphs().map((p) => p.text).filter((t) => /^개정/.test(t)); };
  assert.deepEqual(await hist({ tagStyle: 2 }), ['개정 2020. 3. 00']);
  assert.deepEqual(await hist(ON), ['개정 2026. 12. 23']);
});

test('ZIP: 데이터가 손상되면 알린다', async () => {
  const z = await writeZip([{ name: 'mimetype', data: 'application/hwp+zip' }]); z[45] ^= 1;
  await assert.rejects(readZip(z), /손상/);
});
