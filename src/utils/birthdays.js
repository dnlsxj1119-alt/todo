// 🎂 생일 — 월/일만 저장하고, 화면에 그릴 때 그 해의 날짜로 바꾼다.
// 음력 생일은 해마다 양력 날짜가 달라서 브라우저의 음력 달력(Intl, dangi = 한국 음력)으로 계산한다.
// 변환표를 코드에 싣지 않아도 되고, 틀린 표를 들고 다닐 일도 없다.

const pad = (n) => String(n).padStart(2, '0');
const dsOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

let lunarFmt; // undefined = 아직 안 만듦, null = 이 브라우저는 음력 달력을 못 씀
function getLunarFormatter() {
  if (lunarFmt !== undefined) return lunarFmt;
  lunarFmt = null;
  // 한국 음력(dangi)이 없으면 중국 음력으로 — 드물게 하루 어긋나지만 아예 안 보이는 것보단 낫다
  for (const cal of ['dangi', 'chinese']) {
    try {
      const f = new Intl.DateTimeFormat(`en-u-ca-${cal}`, { month: 'numeric', day: 'numeric' });
      if (f.resolvedOptions().calendar === cal) { lunarFmt = f; break; }
    } catch { /* 다음 달력으로 */ }
  }
  return lunarFmt;
}

export function lunarSupported() {
  return !!getLunarFormatter();
}

// 양력 한 해의 모든 날을 음력으로 바꿔 '음력 월-일 → 양력 날짜들' 표를 만든다 (해마다 한 번만 계산)
const lunarYearCache = new Map();
function lunarTable(year) {
  if (lunarYearCache.has(year)) return lunarYearCache.get(year);
  const fmt = getLunarFormatter();
  const table = new Map();
  if (fmt) {
    const days = [];
    for (let d = new Date(year, 0, 1, 12); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
      const parts = fmt.formatToParts(d);
      const mRaw = parts.find(p => p.type === 'month')?.value ?? '';
      const day = Number(parts.find(p => p.type === 'day')?.value);
      // 윤달('6bis')은 생일로 치지 않는다 — 윤달이 없는 해가 대부분이라 평달 날짜로 지낸다
      const leap = !/^\d+$/.test(mRaw);
      days.push({ ds: dsOf(year, d.getMonth() + 1, d.getDate()), month: parseInt(mRaw, 10), day, leap });
    }
    days.forEach((x, i) => {
      if (x.leap) return;
      const push = (key) => { if (!table.has(key)) table.set(key, []); table.get(key).push(x.ds); };
      push(`${x.month}-${x.day}`);
      // 음력 30일 생일인데 그 해 그 달이 29일까지면 29일(그믐)에 지낸다
      const next = days[i + 1];
      if (x.day === 29 && next && !(next.month === x.month && next.day === 30 && !next.leap)) push(`${x.month}-30`);
    });
  }
  lunarYearCache.set(year, table);
  return table;
}

// 음력 월/일이 그 해(양력)에 오는 날짜들 — 명절 계산(utils/holidays.js)에서도 쓴다
export function lunarDatesInYear(year, month, day) {
  return lunarTable(year).get(`${month}-${day}`) ?? [];
}

// 그 해(양력)에 이 생일이 오는 날짜들. 음력은 한 해에 0번이나 2번 올 수도 있다(음력 11~12월).
export function birthdayDatesInYear(b, year) {
  if (b.lunar) return lunarDatesInYear(year, b.month, b.day);
  // 2월 29일생은 평년엔 28일에
  const last = new Date(year, b.month, 0).getDate();
  return [dsOf(year, b.month, Math.min(b.day, last))];
}

// 여러 해에 걸친 '날짜 → 생일들' 표 (달력 격자는 앞뒤 달까지 보여서 두 해에 걸칠 수 있다)
export function buildBirthdayMap(birthdays, years) {
  const map = {};
  for (const year of new Set(years)) {
    for (const b of birthdays ?? []) {
      for (const ds of birthdayDatesInYear(b, year)) (map[ds] ??= []).push(b);
    }
  }
  return map;
}

// 오늘 이후(오늘 포함) 가장 가까운 생일 날짜
export function nextBirthdayDate(b, todayStr) {
  const y = Number(todayStr.slice(0, 4));
  for (const year of [y, y + 1, y + 2]) {
    const hit = birthdayDatesInYear(b, year).find(ds => ds >= todayStr);
    if (hit) return hit;
  }
  return null;
}

export function daysBetween(fromStr, toStr) {
  const [fy, fm, fd] = fromStr.split('-').map(Number);
  const [ty, tm, td] = toStr.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

export function birthdayLabel(b) {
  return `${b.lunar ? '음력 ' : ''}${b.month}월 ${b.day}일`;
}

export function isValidMonthDay(month, day, lunar) {
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1) return false;
  if (lunar) return day <= 30;
  return day <= new Date(2024, month, 0).getDate(); // 2024 = 윤년 (2/29 허용)
}

// 여러 명 한번에 붙여넣기: 한 줄에 한 명.
//   엄마 3/14 · 아빠 음력 5.2 · 민수 3월 14일 · 지현 0314 · 할머니 1950-08-15 (음)
// 연도가 적혀 있어도 월/일만 쓴다. 못 읽은 줄은 그대로 돌려줘서 화면에 알려 준다.
export function parseBirthdayLines(text) {
  const ok = [];
  const failed = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const lunar = /음력|\(\s*음\s*\)|(^|[\s,])음(?=$|[\s,\d])/.test(line);
    let rest = line.replace(/음력|양력|\(\s*[음양]\s*\)/g, ' ');
    if (lunar) rest = rest.replace(/(^|[\s,])음(?=$|[\s,\d])/, '$1');
    let month, day;
    const patterns = [
      /\d{2,4}\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,2})\.?/,   // 1995-03-14, 95.3.14
      /(?:\d{2,4}\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일?/,  // 3월 14일
      /(\d{1,2})\s*[./-]\s*(\d{1,2})\.?/,                     // 3/14, 3.14
      /(?<!\d)(\d{2})(\d{2})(?!\d)/,                          // 0314
    ];
    for (const re of patterns) {
      const m = re.exec(rest);
      if (!m) continue;
      month = Number(m[1]); day = Number(m[2]);
      rest = rest.replace(m[0], ' ');
      break;
    }
    const name = rest.replace(/[,:\-–·]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (name && isValidMonthDay(month, day, lunar)) ok.push({ name, month, day, lunar });
    else failed.push(line);
  }
  return { ok, failed };
}
