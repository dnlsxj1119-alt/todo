// 🇰🇷 빨간날(관공서 공휴일) — 달력·주간뷰에서 날짜를 빨갛게 칠하고 이름을 붙인다.
//
// 1순위: 한국천문연구원 특일정보(공공데이터포털)를 /api/holidays(functions/api/holidays.js)로 받아 쓴다.
//   나라가 발표한 그대로라 선거일·임시공휴일도 발표되면 따라온다. 받은 건 기기에 저장해 두고 하루에 한 번 새로 받는다.
// 2순위(받기 전·실패·아직 발표 안 된 먼 해): 아래 자체 계산값.
//   양력 공휴일은 고정, 설·추석·부처님오신날은 음력 변환(utils/birthdays.js), 대체공휴일은 규칙대로.
//   선거일·임시공휴일은 계산이 안 돼서 EXTRA 에 손으로 넣어 둔다.

import { lunarDatesInYear } from './birthdays';
import { readStored, writeStored } from './safeStorage';

const pad = (n) => String(n).padStart(2, '0');
const dsOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const shift = (ds, n) => {
  const [y, m, d] = ds.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n, 12);
  return dsOf(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
};
const dowOf = (ds) => {
  const [y, m, d] = ds.split('-').map(Number);
  return new Date(y, m - 1, d, 12).getDay();
};

// 선거일·임시공휴일 (규칙으로 못 구하는 날) — 천문연구원 공식 목록과 맞춰 둔다
const EXTRA = {
  '2016-04-13': '국회의원선거',
  '2016-05-06': '임시공휴일',
  '2017-05-09': '대통령선거',
  '2017-10-02': '임시공휴일',
  '2018-06-13': '지방선거',
  '2020-04-15': '국회의원선거',
  '2020-08-17': '임시공휴일',
  '2022-03-09': '대통령선거',
  '2022-06-01': '지방선거',
  '2023-10-02': '임시공휴일',
  '2024-04-10': '국회의원선거',
  '2024-10-01': '임시공휴일',
  '2025-01-27': '임시공휴일',
  '2025-06-03': '대통령선거',
  '2026-06-03': '지방선거',
  '2028-04-12': '국회의원선거',
  '2030-06-05': '지방선거',
};

// sub: 대체공휴일이 생기는 조건 — 'holiday' 일요일·다른 공휴일과 겹칠 때(설·추석),
// 'weekendOrHoliday' 토·일·다른 공휴일과 겹칠 때(어린이날), 'weekend' 토·일과 겹칠 때.
// from: 그 대체공휴일 규칙이 처음 적용된 해
function baseGroups(year) {
  const g = [
    { name: '신정', days: [dsOf(year, 1, 1)] },
    { name: '삼일절', days: [dsOf(year, 3, 1)], sub: 'weekend', from: 2021 },
    { name: '어린이날', days: [dsOf(year, 5, 5)], sub: 'weekendOrHoliday', from: 2014 },
    { name: '현충일', days: [dsOf(year, 6, 6)] },
    { name: '광복절', days: [dsOf(year, 8, 15)], sub: 'weekend', from: 2021 },
    { name: '개천절', days: [dsOf(year, 10, 3)], sub: 'weekend', from: 2021 },
    { name: '한글날', days: [dsOf(year, 10, 9)], sub: 'weekend', from: 2021 },
    { name: '성탄절', days: [dsOf(year, 12, 25)], sub: 'weekend', from: 2023 },
  ];
  // 2026년부터 공휴일 (공식 목록 기준)
  if (year >= 2026) {
    g.push({ name: '노동절', days: [dsOf(year, 5, 1)], sub: 'weekend', from: 2026 });
    g.push({ name: '제헌절', days: [dsOf(year, 7, 17)], sub: 'weekend', from: 2026 });
  }
  const seol = lunarDatesInYear(year, 1, 1)[0];
  if (seol) g.push({ name: '설날', days: [shift(seol, -1), seol, shift(seol, 1)], sub: 'holiday', from: 2014 });
  const buddha = lunarDatesInYear(year, 4, 8)[0];
  if (buddha) g.push({ name: '부처님오신날', days: [buddha], sub: 'weekend', from: 2023 });
  const chuseok = lunarDatesInYear(year, 8, 15)[0];
  if (chuseok) g.push({ name: '추석', days: [shift(chuseok, -1), chuseok, shift(chuseok, 1)], sub: 'holiday', from: 2014 });
  return g;
}

const yearCache = new Map();
function computedHolidays(year) {
  if (yearCache.has(year)) return yearCache.get(year);
  const map = {}; // ds → [이름]
  const add = (ds, name) => { if (!(map[ds] ??= []).includes(name)) map[ds].push(name); };
  const groups = baseGroups(year);
  groups.forEach(g => g.days.forEach(ds => add(ds, g.name)));
  Object.entries(EXTRA).forEach(([ds, name]) => { if (ds.startsWith(`${year}-`)) add(ds, name); });

  for (const g of groups) {
    if (!g.sub || year < g.from) continue;
    const overlaps = g.days.filter(ds => {
      const dow = dowOf(ds);
      const clash = map[ds].length > 1;
      if (g.sub === 'holiday') return dow === 0 || clash;
      if (g.sub === 'weekendOrHoliday') return dow === 0 || dow === 6 || clash;
      return dow === 0 || dow === 6;
    }).length;
    let cur = g.days[g.days.length - 1];
    for (let n = 0; n < overlaps; n++) {
      do { cur = shift(cur, 1); } while (map[cur] || dowOf(cur) === 0 || dowOf(cur) === 6);
      // 공식 목록은 '대체공휴일(설날)'처럼 무엇의 대체인지 붙인다 — 2024년, 2026년부터 (2025년 이전·2025년은 그냥 '대체공휴일')
      add(cur, year === 2024 || year >= 2026 ? `대체공휴일(${g.name})` : '대체공휴일');
    }
  }
  yearCache.set(year, map);
  return map;
}

// ── 천문연구원 데이터 ──────────────────────────────────────────
const STORE_KEY = (year) => `holidays:v1:${year}`;
const REFRESH_MS = 24 * 60 * 60 * 1000;
const apiYears = new Map();   // year → { ds: [이름] } (받은 해만)
const inFlight = new Set();
const listeners = new Set();
let version = 0;

// 공식 이름 중 해마다 표기가 다르거나 달력에 쓰기 어색한 것만 맞춘다 (자체 계산값도 이 이름을 쓴다)
function niceName(raw) {
  const name = String(raw).trim();
  if (name === '1월1일') return '신정';
  if (name.includes('선거')) {
    if (name.includes('대통령')) return '대통령선거';
    if (name.includes('국회의원')) return '국회의원선거';
    if (name.includes('지방')) return '지방선거';
  }
  return name
    .replace('기독탄신일', '성탄절')
    .replace('석가탄신일', '부처님오신날')
    .replace('대체휴무일', '대체공휴일');
}

function toMap(list) {
  const map = {};
  for (const h of list) {
    const name = niceName(h.name);
    if (!(map[h.date] ??= []).includes(name)) map[h.date].push(name);
  }
  return map;
}

function setYear(year, list) {
  if (!list?.length) return; // 빈 목록(아직 발표 전)은 자체 계산값을 그대로 쓴다
  apiYears.set(year, toMap(list));
  version += 1;
  listeners.forEach(l => l());
}

function readCached(year) {
  try {
    const v = JSON.parse(readStored(STORE_KEY(year)) ?? 'null');
    return v && Array.isArray(v.holidays) ? v : null;
  } catch {
    return null;
  }
}

// 화면에 걸친 해들을 준비한다: 저장해 둔 게 있으면 바로 쓰고, 오래됐거나 없으면 새로 받는다
const triedAt = new Map(); // 실패(키 미설정·오프라인)해도 화면 넘길 때마다 다시 부르지 않게
export function ensureHolidayYears(years) {
  const now = Date.now();
  for (const year of new Set(years)) {
    const cached = readCached(year);
    if (cached && !apiYears.has(year)) setYear(year, cached.holidays);
    if (cached && now - cached.fetchedAt < REFRESH_MS) continue;
    if (inFlight.has(year) || now - (triedAt.get(year) ?? 0) < 10 * 60 * 1000) continue;
    inFlight.add(year);
    triedAt.set(year, now);
    fetch(`/api/holidays?year=${year}`)
      .then(r => (r.ok ? r.json() : null))
      .then(body => {
        if (!Array.isArray(body?.holidays)) return;
        writeStored(STORE_KEY(year), JSON.stringify({ fetchedAt: Date.now(), holidays: body.holidays }));
        setYear(year, body.holidays);
      })
      .catch(() => { /* 오프라인·개발 서버(함수 없음) → 자체 계산값 */ })
      .finally(() => inFlight.delete(year));
  }
}

export function subscribeHolidays(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const holidayVersion = () => version;

// 여러 해에 걸친 '날짜 → 공휴일 이름들' 표 (달력 격자는 앞뒤 해에 걸칠 수 있다)
export function buildHolidayMap(years) {
  const out = {};
  for (const y of new Set(years)) Object.assign(out, apiYears.get(y) ?? computedHolidays(y));
  return out;
}

export function holidayLabel(names) {
  return names?.length ? names.join('·') : '';
}
