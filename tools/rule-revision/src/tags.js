// 개정 태그(<개정 2020. 7. 24.>, [본조신설 2021. 3. 19.], 삭제<...> 등) 읽기·만들기

const D = '\\d{2,4}\\s*[.\\-/]\\s*\\d{1,2}\\s*[.\\-/]\\s*\\d{1,2}\\s*\\.?';
const KINDS = '개정|신설|삭제|전문개정|전부개정|제목개정|본조신설|본조삭제|이동|종전';
const LT = '[<〈＜]'; const GT = '[>〉＞]'; // 꺾쇠는 반각·전각 모두
// 날짜 사이는 쉼표 또는 띄어쓰기만: (개정 2020.09.10. 2021.11.14. 2022.12.06., 2025. 12. 9.)
const LIST = `(?:\\s*,?\\s*(?:(?:${KINDS})\\s*)?${D})*`;
// <개정 2020. 7. 24., 2021. 1. 1.> <신설 2020. 1. 1., 개정 2021. 1. 1.> <개정> (결재용) 〈개정 …〉
const ANGLE = new RegExp(`\\s*${LT}\\s*(?:${KINDS})(?:\\s*${D}|\\s*,?\\s*(?:(?:${KINDS})\\s*)?${D}|\\s*\\([^)]*\\))*\\s*${GT}`, 'g');
// [본조신설 2021. 3. 19.] [제목개정 ...] [종전 제3조는 제4조로 이동 <...>] [제5조에서 이동 <...>]
const SQUARE = new RegExp(`\\s*\\[\\s*(?:본조신설|제목개정|전문개정|전부개정|본조삭제|종전)[^\\]]*\\]|\\s*\\[[^\\]]*이동\\s*${LT}[^\\]]*\\]`, 'g');
// (개정 2020. 7. 24.) (신설2016.7.11.) (삭제 2020.1.1) (신설 2015.4.20., 개정 2025. 9. 11.)
const PAREN = new RegExp(`\\s*\\(\\s*(?:${KINDS})\\s*${D}${LIST}\\s*\\)`, 'g');
// 삭제<2021. 3. 19.> / 삭제 <...>
const DELETED = new RegExp(`^\\s*삭\\s*제\\s*(?:${LT}\\s*${D}(?:\\s*,\\s*${D})*\\s*${GT})?\\s*$`);
// 글이 태그뿐인 삭제 항목: "<삭제>", "(삭제 2020. 1. 1.)"
const DELETED_TAG = new RegExp(`^\\s*(?:${LT}\\s*삭\\s*제\\s*${GT}|\\(\\s*삭\\s*제\\s*${D}${LIST}\\s*\\)|${LT}\\s*삭\\s*제\\s*${D}${LIST}\\s*${GT})\\s*$`);

/**
 * 개정 태그를 모두 뺀다. 신구대비표·비교에는 태그를 넣지 않는다(태그만 붙은 곳은 바뀐 것이 아님).
 * DLMS는 "(신설2016.7.11.)"처럼 띄어 쓰지 않은 괄호 태그를 본문으로 읽어 대비표에 남겼지만, 여기서는 이것도 태그로 본다.
 */
export function stripTags(s) {
  return s.replace(SQUARE, '').replace(ANGLE, '').replace(PAREN, '');
}

export function isDeletedText(s) {
  if (DELETED_TAG.test(s)) return true;
  const t = s.replace(SQUARE, '').replace(PAREN, '');
  return DELETED.test(t);
}

export const norm = (s) => stripTags(s).replace(/[\s 　]+/g, ' ').trim();

/** 날짜 → "2025. 12. 11." */
export function fmtDate(d, { fill = 0 } = {}) {
  const [y, m, dd] = toYMD(d);
  const f = (n) => (fill === 1 ? String(n).padStart(2, '0') : fill === 2 ? String(n).padStart(2, ' ') : String(n));
  return `${y}. ${f(m)}. ${f(dd)}.`;
}
export function fmtKoreanDate(d) {
  const [y, m, dd] = toYMD(d);
  return `${y}년 ${m}월 ${dd}일`;
}
function toYMD(d) {
  if (d instanceof Date) return [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  const m = /(\d{4})\D*(\d{1,2})\D*(\d{1,2})/.exec(String(d));
  if (!m) throw new Error(`날짜 형식이 아닙니다: ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** 새 태그 문자열. style 0: <개정 2025. 12. 11.>, 1: (개정 2025. 12. 11.) */
export function tag(kind, date, { style = 0, fill = 0 } = {}) {
  const d = fmtDate(date, { fill });
  if (kind === '본조신설' || kind === '제목개정' || kind === '전문개정') return `[${kind} ${d}]`;
  if (kind === '삭제') return `삭제<${d}>`;
  return style === 1 ? `(${kind} ${d})` : `<${kind} ${d}>`;
}

/** 결재용(날짜 없는) 태그: 결재가 끝나면 날짜를 넣는다. <개정> <신설> <삭제> [본조신설] [제목개정] */
export function draftTag(kind) {
  if (kind === '본조신설' || kind === '제목개정' || kind === '전문개정') return `[${kind}]`;
  return `<${kind}>`;
}

/**
 * 문단 끝에 이미 태그가 있으면 날짜를 이어 붙인 새 태그를 돌려준다.
 * <개정 2020. 7. 24.> + 개정 2025. 12. 11. → <개정 2020. 7. 24., 2025. 12. 11.>
 * <신설 2020. 1. 1.>  + 개정 2025. 12. 11. → <신설 2020. 1. 1., 개정 2025. 12. 11.>
 * 반환: {from, to} 또는 null(이어 붙일 태그 없음)
 */
export function mergeTrailingTag(paraText, kind, date, opts = {}) {
  const re = new RegExp(`<\\s*(개정|신설)((?:\\s*,?\\s*(?:(?:개정|신설)\\s*)?${D})+)\\s*>\\s*$`);
  const m = re.exec(paraText.trimEnd());
  if (!m) return null;
  const d = fmtDate(date, opts);
  if (m[2].includes(d.replace(/\.$/, ''))) return { from: m[0], to: m[0], already: true };
  const body = m[1] + m[2];
  const kindsUsed = body.match(/개정|신설/g);
  const lastKind = kindsUsed[kindsUsed.length - 1];
  const add = lastKind === kind ? `, ${d}` : `, ${kind} ${d}`;
  const inner = m[0].replace(/\s*>\s*$/, '');
  return { from: m[0], to: `${inner}${add}>` };
}

export function hasTagForDate(paraText, date, opts = {}) {
  return paraText.includes(fmtDate(date, opts).replace(/\.$/, ''));
}

export const HISTORY_RE = /^\s*[ㆍ·(\[]?\s*(제\s*정|(?:일부|전부|전문|전면|부분)?\s*개\s*정|폐\s*지|시\s*행)(?:\(\d+\))?\s*[:\s]*(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*\.?\s*[)\]]?\s*$/;
