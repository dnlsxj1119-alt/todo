import { toDateString, addDays } from './dateUtils';

// 메모 분류 추천 — 막 적은 메모를 다시 찾아보게 하려고 도입 (사용자: "막 적으면 규칙기반으로 나눠서").
// 외부 서비스 없이 단어마다 점수를 더해 가장 높은 분류를 고른다. 2점이 안 되면 추천하지 않는다.
// 처음엔 바로 분류했는데 **추천만 하고 눌러야 적용**되게 바꿨다. 안 누르면 '미분류' (사용자 요청).
// 추천과 다른 분류를 고르면 그 제목의 단어를 배운다.
export const MEMO_CATS = { todo: '할일', book: '책', study: '공부', later: '나중에', misc: '잡다', none: '미분류' };

// '책으로' / '할일로'
export const catRo = c => MEMO_CATS[c] + (c === 'book' ? '으로' : '로');

const RULES = [
  ['todo', 3, /예약|신청|제출|전화|연락|결제|납부|예매|갱신|주문|반납|환불|맡기기|챙기기|보내기|장보기|사야|해야|할 ?일|할 ?것/],
  // '~하기'로 끝나는 줄. '이야기·후기·일기·읽기'처럼 할일이 아닌 낱말은 뺀다
  ['todo', 2, /[가-힣]*(?:[^이야후일경여거저인읽보\s])기$/m],
  ['todo', 2, /내일|모레|[월화수목금토일]요일|까지/],
  ['todo', 1, /오늘/],
  ['book', 3, /(?:^|[^가-힣])책(?![상임장자정])|독서|저자|작가|챕터|구절|소설|에세이|『/],
  ['book', 2, /\d+ ?(?:쪽|페이지|장(?![가-힣]))|p\.? ?\d+|읽고|읽은|읽음|문장/],
  ['study', 3, /공부|강의|인강|개념|오답|시험|자격증|문법|공식|이론|암기|복습|예습|기출|토익|sql|외우기/i],
  ['study', 2, /정리|문제|단어|정의|차이|원리|용어/],
  ['later', 4, /https?:\/\/|www\./],
  ['later', 3, /나중에|링크|영상|유튜브|기사|맛집|레시피|가보고|가 보고|보고 ?싶|볼 ?것|추천|참고/],
];
const STOP = /^(오늘|내일|모레|그냥|나중에|이거|그거|정리|관련)$/;

export function memoWords(text) {
  return [...new Set(String(text ?? '').normalize('NFC').toLowerCase()
    .split(/[^0-9a-z가-힣]+/)
    .filter(w => w.length > 1 && !/^\d+$/.test(w) && !STOP.test(w)))];
}

// 사용자가 분류를 직접 고친 메모의 제목 단어 → 분류. 같은 단어면 나중에 적은 메모가 이긴다.
export function buildLearned(memos) {
  const learned = new Map();
  [...memos]
    .filter(m => !m.auto && m.category !== 'none')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .forEach(m => memoWords(m.lines[0]?.t).forEach(w => learned.set(w, m.category)));
  return learned;
}

// 추천할 게 없으면 category 가 'none'
export function classifyMemo(text, learned = new Map()) {
  const t = String(text ?? '').normalize('NFC');
  const score = {};
  const why = {};
  const hit = (cat, n, word) => {
    score[cat] = (score[cat] ?? 0) + n;
    why[cat] ??= word.replace(/^[^0-9A-Za-z가-힣『]+/, '').trim();
  };
  for (const [cat, n, re] of RULES) {
    const m = t.match(re);
    if (m) hit(cat, n, m[0]);
  }
  // 조사가 붙어도 알아보게 앞부분이 같으면 같은 단어로 본다 ('팩토링' ↔ '팩토링을')
  for (const w of memoWords(t)) {
    for (const [known, cat] of learned) if (w.startsWith(known)) hit(cat, 5, known);
  }
  const best = Object.keys(MEMO_CATS)
    .filter(c => score[c] >= 2)
    .sort((a, b) => score[b] - score[a])[0] ?? 'none';
  return { category: best, why: why[best] ?? '' };
}

// 할일 메모에 적은 날짜 읽기: 오늘/내일/모레, (다음 주) ○요일, ○월 ○일.
// '매주 월요일'처럼 되풀이되는 말은 하루로 정할 수 없어 읽지 않는다.
export function readMemoDate(text, today) {
  const t = String(text ?? '').normalize('NFC');
  if (/매일|매주|매달|마다/.test(t)) return null;
  const md = t.match(/(\d{1,2})월 ?(\d{1,2})일/);
  if (md) {
    const [mo, d] = [Number(md[1]), Number(md[2])];
    const year = Number(today.slice(0, 4));
    for (const y of [year, year + 1]) {
      const date = new Date(y, mo - 1, d);
      if (date.getMonth() !== mo - 1 || date.getDate() !== d) continue;
      const ds = toDateString(date);
      if (ds >= today) return ds;
    }
    return null;
  }
  const dow = new Date(today + 'T00:00').getDay();
  const wd = t.match(/([월화수목금토일])요일/);
  if (wd) {
    const target = '일월화수목금토'.indexOf(wd[1]);
    if (/다음 ?주/.test(t)) {
      const monday = addDays(today, 7 - ((dow + 6) % 7)); // 다음 주 월요일
      return addDays(monday, (target + 6) % 7);
    }
    return addDays(today, (target - dow + 7) % 7 || 7);
  }
  if (/모레/.test(t)) return addDays(today, 2);
  if (/내일/.test(t)) return addDays(today, 1);
  if (/오늘/.test(t)) return today;
  return null;
}

// ── 다시 보기 ──────────────────────────────────────────────
// 적어 두고 다시 안 보게 되는 문제 때문에 도입. 책·공부는 간격을 늘려 세 번, 나머지는 일주일 뒤 한 번.
const REVIEW_STEPS = { todo: [7], book: [1, 7, 30], study: [1, 7, 30], later: [7], misc: [7], none: [7] };
export const REVIEW_PER_DAY = 3; // 밀려도 한꺼번에 쏟아지지 않게
// 휴지통에 두는 기간. 지나면 앱을 열 때 완전히 지운다
export const TRASH_DAYS = 30;
const DAY = 86400000;
export const trashDaysLeft = deletedAt => Math.max(1, Math.ceil((Date.parse(deletedAt) + TRASH_DAYS * DAY - Date.now()) / DAY));
export const trashCutoff = () => new Date(Date.now() - TRASH_DAYS * DAY).toISOString();
// 글도 연결된 할일도 없는 메모
export const isBlank = lines => !lines.some(l => l.t?.trim() || l.itemId != null);

export const SNOOZE_DAYS = [1, 3, 7];

export function firstReview(category, today) {
  return { reviewStep: 0, reviewOn: addDays(today, REVIEW_STEPS[category][0]) };
}

export function nextReview(memo, today) {
  const days = REVIEW_STEPS[memo.category]?.[memo.reviewStep + 1];
  return days
    ? { reviewStep: memo.reviewStep + 1, reviewOn: addDays(today, days), reviewedOn: today }
    : { reviewOn: null, reviewedOn: today };
}

// 할일은 끝냈거나 날짜를 정해 달력에 있으면 다시 물을 필요가 없다. 메모 안의 체크박스는 보지 않는다.
// lines 는 연결된 할일의 완료·날짜까지 합친 값(resolveLines)이어야 한다.
export function isSettled(memo) {
  const tasks = memo.lines.filter(l => l.itemId != null);
  return memo.category === 'todo' && tasks.length > 0 && tasks.every(l => l.c || l.date);
}

export function reviewQueue(memos, today) {
  const seen = memos.filter(m => m.reviewedOn === today).length;
  const queue = memos
    .filter(m => m.reviewOn && m.reviewOn <= today && m.reviewedOn !== today && !isSettled(m))
    .sort((a, b) => a.reviewOn.localeCompare(b.reviewOn) || Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .slice(0, Math.max(0, REVIEW_PER_DAY - seen));
  return { seen, queue };
}

// 할일과 연결된 줄은 제목·완료·날짜를 할일 쪽 값으로 보여 준다(달력에서 고쳐도 메모가 따라가게).
// 달력에서 지운 할일이면 연결을 풀고 메모에 적힌 글만 남긴다.
export function resolveLines(lines, itemsById) {
  return lines.map(l => {
    if (l.itemId == null) return { ...l, date: null };
    const item = itemsById.get(l.itemId);
    if (!item) return { ...l, itemId: null, date: null };
    const same = l.t.trim() === item.title; // 제목이 달력에서 바뀌었으면 서식(m) 위치가 안 맞으니 버린다
    return { ...l, t: same ? l.t : item.title, m: same ? l.m : undefined, c: !!item.completed, date: item.date || null };
  });
}

export function shortDate(ds, today) {
  if (ds === today) return '오늘';
  if (ds === addDays(today, 1)) return '내일';
  const d = new Date(ds + 'T00:00');
  return `${d.getMonth() + 1}/${d.getDate()}(${'일월화수목금토'[d.getDay()]})`;
}
