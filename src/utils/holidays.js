// 🇰🇷 빨간날(관공서 공휴일) — 달력·주간뷰에서 날짜를 빨갛게 칠하고 이름을 붙인다.
// 양력 공휴일은 고정, 설·추석·부처님오신날은 생일과 같은 음력 변환(utils/birthdays.js)으로 해마다 계산한다.
// 대체공휴일도 규칙대로 계산한다. 선거일·임시공휴일만은 정해질 때마다 EXTRA 에 손으로 넣는다.

import { lunarDatesInYear } from './birthdays';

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

// 선거일·임시공휴일 (규칙으로 못 구하는 날)
const EXTRA = {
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
  const seol = lunarDatesInYear(year, 1, 1)[0];
  if (seol) g.push({ name: '설날', days: [shift(seol, -1), seol, shift(seol, 1)], sub: 'holiday', from: 2014 });
  const buddha = lunarDatesInYear(year, 4, 8)[0];
  if (buddha) g.push({ name: '부처님오신날', days: [buddha], sub: 'weekend', from: 2023 });
  const chuseok = lunarDatesInYear(year, 8, 15)[0];
  if (chuseok) g.push({ name: '추석', days: [shift(chuseok, -1), chuseok, shift(chuseok, 1)], sub: 'holiday', from: 2014 });
  return g;
}

const yearCache = new Map();
function holidaysOfYear(year) {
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
      add(cur, '대체공휴일');
    }
  }
  yearCache.set(year, map);
  return map;
}

// 여러 해에 걸친 '날짜 → 공휴일 이름들' 표 (달력 격자는 앞뒤 해에 걸칠 수 있다)
export function buildHolidayMap(years) {
  const out = {};
  for (const y of new Set(years)) Object.assign(out, holidaysOfYear(y));
  return out;
}

export function holidayLabel(names) {
  return names?.length ? names.join('·') : '';
}
