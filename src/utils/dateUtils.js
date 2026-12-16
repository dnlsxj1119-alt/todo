export function getWeekStart(date) {
  const d = new Date(date);
  const day = d.getDay(); // 0=Sun
  const diff = d.getDate() - day + (day === 0 ? -6 : 1); // Monday start
  return new Date(d.setDate(diff));
}

export function getWeekDays(weekStart) {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
}

export function getMonthGrid(year, month) {
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startDay = firstDay.getDay(); // 0=Sun

  const days = [];
  // Prev month padding
  for (let i = 0; i < startDay; i++) {
    const d = new Date(year, month, -startDay + i + 1);
    days.push({ date: d, isCurrentMonth: false });
  }
  // Current month
  for (let d = 1; d <= lastDay.getDate(); d++) {
    days.push({ date: new Date(year, month, d), isCurrentMonth: true });
  }
  // Next month padding to fill grid
  const remaining = 42 - days.length;
  for (let i = 1; i <= remaining; i++) {
    days.push({ date: new Date(year, month + 1, i), isCurrentMonth: false });
  }
  return days;
}

export function toDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isToday(date) {
  return toDateString(date) === toDateString(new Date());
}

export function formatMonthYear(date) {
  return date.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long' });
}

export function getMonthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// 달을 월요일 시작 ~ 일요일 끝 실제 주차로 나눈다 (1일이 속한 주부터 말일이 속한 주까지)
export function getMonthWeekRanges(date) {
  const year = date.getFullYear();
  const month = date.getMonth();
  const lastDay = new Date(year, month + 1, 0);
  const fmt = (d) => `${d.getMonth() + 1}.${d.getDate()}`;

  const weeks = [];
  let weekStart = getWeekStart(new Date(year, month, 1));
  let i = 0;
  while (weekStart <= lastDay) {
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    weeks.push({
      week: i,
      startDate: toDateString(weekStart),
      endDate: toDateString(weekEnd),
      label: `${fmt(weekStart)} – ${fmt(weekEnd)}`,
    });
    weekStart = new Date(weekStart);
    weekStart.setDate(weekStart.getDate() + 7);
    i++;
  }
  return weeks;
}

export function formatWeekRange(weekStart) {
  const end = new Date(weekStart);
  end.setDate(weekStart.getDate() + 6);
  const opts = { month: 'long', day: 'numeric' };
  return `${weekStart.toLocaleDateString('ko-KR', opts)} - ${end.toLocaleDateString('ko-KR', opts)}`;
}

export const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];
export const DAY_NAMES_WEEK = ['월', '화', '수', '목', '금', '토', '일'];

// 하루를 00시부터 6시간씩 네 줄로 나눈다 (2026-12-16 사용자 결정).
// 예전엔 아침 06시로 시작하고 '밤'이 21:00~06:00 이라 맨 아래에 있었는데,
// 그러면 24일 03:00 일정이 24일 칸 맨 아래(=24일 밤을 지난 25일 새벽처럼)에 그려졌다.
export const TIME_SLOTS = [
  { key: 'dawn',    label: '새벽', emoji: '🌙', range: '00:00 – 06:00' },
  { key: 'morning', label: '아침', emoji: '🌅', range: '06:00 – 12:00' },
  { key: 'lunch',   label: '점심', emoji: '☀️',  range: '12:00 – 18:00' },
  { key: 'evening', label: '저녁', emoji: '🌆', range: '18:00 – 24:00' },
];

export const TIME_SLOT_ORDER = ['dawn', 'morning', 'lunch', 'evening'];

// DB(items.time_slot)에는 예전 값(morning/lunch/evening/night/all)만 쓴다 — 테이블에 값 제약이
// 있는지 저장소에서 확인할 수 없어서 새 값('dawn')을 넣지 않는다. 시간대 줄은 어차피 시간에서
// 다시 구하므로(useItems toLocal) 저장값은 참고용이다. 새벽은 예전 '밤'에 들어 있던 자리라 'night'.
export function slotToDb(slot) {
  return slot === 'dawn' ? 'night' : slot;
}

export function getSpanCount(startSlot, endSlot) {
  const s = TIME_SLOT_ORDER.indexOf(startSlot);
  const e = TIME_SLOT_ORDER.indexOf(endSlot);
  if (s === -1 || e === -1 || e <= s) return 1;
  return e - s + 1;
}

// 시간대 행 높이 (px) — 시간당 30px, 네 줄 모두 6시간이라 180px (App.css .week-grid 와 맞춘다)
export const SLOT_HEIGHTS = { dawn: 180, morning: 180, lunch: 180, evening: 180 };
export const SLOT_START_H  = { dawn: 0,   morning: 6,   lunch: 12,  evening: 18  };
const PX_PER_HOUR = 30;
const GRID_GAP = 1;

export function timeToSlotPx(timeStr, slotKey) {
  if (!timeStr || SLOT_START_H[slotKey] === undefined) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  const hours = h - SLOT_START_H[slotKey] + m / 60;
  return Math.max(0, Math.min(hours * PX_PER_HOUR, SLOT_HEIGHTS[slotKey]));
}

// 카드 최소 높이. 이보다 낮으면 셀 안에 못 들어가는 경우가 생기므로 fitInCell 로 보정한다
const MIN_CARD_PX = 36;

// 셀(스팬 포함) 전체 높이 — 카드는 이 안에 들어와야 .wg-cell 의 overflow:hidden 에 안 잘린다
function cellHeightPx(startSlot, span) {
  const startIdx = TIME_SLOT_ORDER.indexOf(startSlot);
  let h = 0;
  for (let i = 0; i < span; i++) {
    const slot = TIME_SLOT_ORDER[startIdx + i];
    if (!slot) break;
    h += (i ? GRID_GAP : 0) + SLOT_HEIGHTS[slot];
  }
  return h;
}

// 제목 한 줄짜리 콤팩트 카드가 들어가는 최소 높이 (.week-card--compact 패딩 3px 기준)
const MIN_COMPACT_PX = 26;

// 슬롯 끝 가까이 시작하는 짧은 일정(예: 저녁 20:00)은 최소 높이 때문에 셀 아래로 삐져나와 잘렸다.
// 한 줄 카드가 들어갈 자리가 남으면 시작 시각 자리는 지키고 높이만 줄인다 — 그래야 20:00에 끝나는
// 앞 일정과 맞닿아 보이고 겹침 스택으로 밀리지 않는다. 그마저 없으면 최소한만 위로 당긴다.
function fitInCell(style, cellH) {
  if (!cellH || style.top + style.height <= cellH) return style;
  const room = cellH - style.top;
  if (room >= MIN_COMPACT_PX) return { ...style, height: room };
  const height = Math.min(cellH, MIN_COMPACT_PX);
  return { ...style, top: cellH - height, height };
}

// 다일 이벤트 시작일: 시작 시간부터 그날 끝(저녁 줄 끝)까지 채우는 높이
function getMultiDayStartStyle(item) {
  const top = timeToSlotPx(item.time, item.timeSlot);
  const startIdx = TIME_SLOT_ORDER.indexOf(item.timeSlot);
  const endIdx = TIME_SLOT_ORDER.length - 1;
  let height = SLOT_HEIGHTS[item.timeSlot] - top;
  for (let i = startIdx + 1; i <= endIdx; i++) {
    height += GRID_GAP + SLOT_HEIGHTS[TIME_SLOT_ORDER[i]];
  }
  return { position: 'absolute', top, left: 4, right: 4, height: Math.max(MIN_CARD_PX, height) };
}

export function getEndDayCardStyle(item, slot) {
  const endSlotKey = item.endTime ? getEndTimeSlot(item.endTime) : TIME_SLOT_ORDER[TIME_SLOT_ORDER.length - 1];
  const endIdx = TIME_SLOT_ORDER.indexOf(endSlotKey);
  const slotIdx = TIME_SLOT_ORDER.indexOf(slot);
  if (slotIdx < endIdx) {
    return { position: 'absolute', top: 0, left: 4, right: 4, bottom: 0, opacity: 0.75 };
  }
  const endPx = timeToSlotPx(item.endTime, endSlotKey);
  return { position: 'absolute', top: 0, left: 4, right: 4, height: Math.max(16, endPx), opacity: 0.75 };
}

export function getCardStyle(item, span, spanStartSlot = null) {
  if (item.type === 'todo' || !item.time) return {};

  const cellStartSlot = spanStartSlot || item.timeSlot;
  const cellH = cellHeightPx(cellStartSlot, span);

  // 다일 이벤트 시작일(자기 슬롯 셀): 그날 끝까지 채우는 스타일
  // spanStartSlot이 없거나 자기 슬롯과 같으면 primary 셀임
  if (item.endDate && item.endDate > item.date && (!spanStartSlot || spanStartSlot === item.timeSlot)) {
    return fitInCell(getMultiDayStartStyle(item), cellH);
  }

  // 스패닝 셀 안에 있는 다른 슬롯 항목은 위 슬롯 높이만큼 top 오프셋 추가
  const cellStartIdx = TIME_SLOT_ORDER.indexOf(cellStartSlot);
  const itemSlotIdx  = TIME_SLOT_ORDER.indexOf(item.timeSlot);
  let topOffset = 0;
  for (let i = cellStartIdx; i < itemSlotIdx; i++) {
    topOffset += SLOT_HEIGHTS[TIME_SLOT_ORDER[i]] + GRID_GAP;
  }

  const startPx = timeToSlotPx(item.time, item.timeSlot);
  const top = topOffset + startPx;

  if (!item.endTime) {
    const maxH = SLOT_HEIGHTS[item.timeSlot] - startPx;
    return fitInCell({ position: 'absolute', top, left: 4, right: 4, height: Math.max(MIN_CARD_PX, maxH) }, cellH);
  }

  const endSlot  = getEndTimeSlot(item.endTime);
  const endSlotIdx = TIME_SLOT_ORDER.indexOf(endSlot);
  const endPx   = timeToSlotPx(item.endTime, endSlot);

  let height;
  if (endSlotIdx === itemSlotIdx) {
    height = endPx - startPx;
  } else {
    height = SLOT_HEIGHTS[item.timeSlot] - startPx;
    for (let i = itemSlotIdx + 1; i <= endSlotIdx; i++) {
      height += GRID_GAP;
      height += i < endSlotIdx ? SLOT_HEIGHTS[TIME_SLOT_ORDER[i]] : endPx;
    }
  }

  return fitInCell({ position: 'absolute', top, left: 4, right: 4, height: Math.max(MIN_CARD_PX, height) }, cellH);
}

export function getTimeSlotFromTime(time) {
  if (!time) return 'morning';
  const [h] = time.split(':').map(Number);
  if (h < 6) return 'dawn';
  if (h < 12) return 'morning';
  if (h < 18) return 'lunch';
  return 'evening';
}

// 종료 시각 전용 슬롯 판정: 다음 슬롯 시작 정각에 딱 끝나면
// 그 슬롯이 아니라 이전 슬롯의 끝으로 본다 (예: 18:00 종료 = '점심'의 끝, '저녁' 아님)
export function getEndTimeSlot(time) {
  if (!time) return TIME_SLOT_ORDER[TIME_SLOT_ORDER.length - 1];
  const [h, m] = time.split(':').map(Number);
  const slot = getTimeSlotFromTime(time);
  const idx = TIME_SLOT_ORDER.indexOf(slot);
  if (m === 0 && h === SLOT_START_H[slot] && idx > 0) return TIME_SLOT_ORDER[idx - 1];
  return slot;
}

// 시작·종료 시각을 deltaHours 만큼 민다 (주간뷰에서 다른 시간대 줄로 끌었을 때).
// date 는 옮긴 뒤 시작일. 종료가 자정을 넘기면 종료일을 다음날로, 다시 당일로 들어오면 비운다.
// 종료 시각이 없으면 종료일은 건드리지 않는다(호출한 쪽이 날짜 간격으로 맞춘다).
export function shiftTimes(item, deltaHours, date) {
  const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const fmt = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
  const startMin = toMin(item.time);
  const delta = deltaHours * 60;
  const out = { time: fmt(startMin + delta) };
  if (item.endTime) {
    const days = item.endDate && item.endDate > item.date
      ? Math.round((new Date(item.endDate) - new Date(item.date)) / 86400000) : 0;
    let end = toMin(item.endTime) + days * 1440;
    if (end <= startMin) end += 1440;
    end += delta;
    const endDays = Math.floor(end / 1440);
    out.endTime = fmt(end - endDays * 1440);
    out.endDate = endDays > 0 ? addDays(date, endDays) : '';
  }
  return out;
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d + n);
  return toDateString(date);
}

function addMonthsClamped(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const target = new Date(y, m - 1 + n, 1);
  const daysInMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d, daysInMonth));
  return toDateString(target);
}

export function getRecurrenceDates(startDateStr, endDateStr, frequency, weekdays = [], max = 200) {
  if (!startDateStr || !endDateStr || startDateStr > endDateStr) return [startDateStr].filter(Boolean);
  const dates = [];

  if (frequency === 'weekday') {
    if (weekdays.length === 0) return [startDateStr];
    let cursor = startDateStr;
    while (cursor <= endDateStr && dates.length < max) {
      const [y, m, d] = cursor.split('-').map(Number);
      const dow = new Date(y, m - 1, d).getDay();
      if (weekdays.includes(dow)) dates.push(cursor);
      cursor = addDays(cursor, 1);
    }
    return dates;
  }

  let cursor = startDateStr;
  let step = 0;
  while (cursor <= endDateStr && dates.length < max) {
    dates.push(cursor);
    step += 1;
    if (frequency === 'daily') cursor = addDays(startDateStr, step);
    else if (frequency === 'weekly') cursor = addDays(startDateStr, step * 7);
    else if (frequency === 'monthly') cursor = addMonthsClamped(startDateStr, step);
    else break;
  }
  return dates;
}
