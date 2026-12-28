import { useState, useMemo, useRef, Fragment } from 'react';
import {
  getWeekDays, getWeekStart, toDateString, isToday, formatWeekRange,
  TIME_SLOTS, TIME_SLOT_ORDER, DAY_NAMES_WEEK,
  getTimeSlotFromTime, getEndTimeSlot, getSpanCount, getCardStyle, getEndDayCardStyle,
  SLOT_HEIGHTS, timeToSlotPx,
} from '../utils/dateUtils';
import { habitAppliesToDate, habitChipLabel } from '../utils/habitStats';
import { isWeekBar, isSpanTodo, weekBarEnd } from '../hooks/useItems';
import { SpanChip, BirthdayChip } from './CalendarView';
import { buildBirthdayMap } from '../utils/birthdays';
import { holidayLabel } from '../utils/holidays';
import { useHolidayMap } from '../hooks/useHolidayMap';
import { useDayKeys } from '../hooks/useDayKeys';
import { useScrollToToday } from '../hooks/useScrollToToday';
import { buildDeadlineMap } from '../utils/deadlines';
import { buildProjectSpans, hasProjectSpan } from '../utils/projectSpans';
import TodoPanel from './TodoPanel';

// 마감 칩의 종류별 기호: 카테고리 🏁 · 태스크 📌 · 할일 📕(목록의 마감일 칩과 같은 기호)
const DEADLINE_EMOJI = { task: '📌', item: '📕', project: '🏁' };

const TYPE_COLOR = {
  todo:      'week-card--purple',
  education: 'week-card--red',
  schedule:  'week-card--green',
};

// 이보다 낮은 카드는 시간 줄이 카드 밖으로 삐져나오므로 제목만 보인다 (시간은 툴팁으로)
const COMPACT_CARD_PX = 44;
const isCompactCard = (style) => typeof style?.height === 'number' && style.height < COMPACT_CARD_PX;

function GoogleWeekCard({ event, cardStyle, onToggle }) {
  return (
    <div
      className={`week-card week-card--google ${event.completed ? 'week-card--done' : ''} ${isCompactCard(cardStyle) ? 'week-card--compact' : ''}`}
      style={cardStyle}
      onClick={(e) => { e.stopPropagation(); if (event.htmlLink) window.open(event.htmlLink, '_blank', 'noopener'); }}
      title={`${event.calendarSummary ?? 'Google 캘린더'}: ${event.title}`}
    >
      <div className="week-card-top">
        <button className="card-check" style={{ opacity: 1 }}
          onClick={(e) => { e.stopPropagation(); onToggle?.(event.id); }}
          aria-label={event.completed ? '완료 취소' : '완료'}>
          {event.completed ? '✓' : '📆'}
        </button>
        <span className="card-title">{event.title}</span>
      </div>
      {event.time && <div className="card-time">⏰ {event.time}{event.endTime ? ` – ${event.endTime}` : ''}</div>}
    </div>
  );
}

function GoogleAllDayChip({ event, onToggle }) {
  return (
    <div
      className={`chip chip--google ${event.completed ? 'chip--done' : ''}`}
      onClick={(e) => { e.stopPropagation(); if (event.htmlLink) window.open(event.htmlLink, '_blank', 'noopener'); }}
      title={`${event.calendarSummary ?? 'Google 캘린더'}: ${event.title}`}
    >
      <span
        className="chip-check"
        style={{ opacity: 1 }}
        onClick={(e) => { e.stopPropagation(); onToggle?.(event.id); }}
        role="checkbox"
        aria-checked={event.completed}
        tabIndex={0}
        onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onToggle?.(event.id))}
      >
        {event.completed ? '✓' : '📆'}
      </span>
      <span className="chip-title">{event.title}</span>
    </div>
  );
}

// 좁은 화면(모바일) 아젠다 뷰에서 쓰는 콤팩트 칩
const CHIP_COLOR = {
  todo:      'chip--purple',
  education: 'chip--red',
  schedule:  'chip--green',
};

function AgendaItemChip({ item, dateStr, onItemClick, onToggle }) {
  const isCont = item.date !== dateStr;
  return (
    <div
      className={`chip ${CHIP_COLOR[item.type] || ''} ${item.completed ? 'chip--done' : ''} ${item.status === 'cancelled' ? 'chip--cancelled' : ''}`}
      onClick={(e) => { e.stopPropagation(); onItemClick(item); }}
    >
      <span
        className="chip-check"
        role="checkbox"
        aria-checked={item.completed}
        tabIndex={0}
        onClick={(e) => { e.stopPropagation(); onToggle(item.id); }}
        onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onToggle(item.id))}
      >
        {item.completed ? '✓' : '○'}
      </span>
      {!isCont && item.time && <span className="chip-time">{item.time}</span>}
      <span className="chip-title">{isCont ? `↩ ${item.title}` : item.title}</span>
    </div>
  );
}

function AgendaGoogleChip({ event, onToggle }) {
  return (
    <div
      className={`chip chip--google ${event.completed ? 'chip--done' : ''}`}
      onClick={(e) => { e.stopPropagation(); if (event.htmlLink) window.open(event.htmlLink, '_blank', 'noopener'); }}
      title={`${event.calendarSummary ?? 'Google 캘린더'}: ${event.title}`}
    >
      <span
        className="chip-check"
        style={{ opacity: 1 }}
        role="checkbox"
        aria-checked={event.completed}
        tabIndex={0}
        onClick={(e) => { e.stopPropagation(); onToggle?.(event.id); }}
        onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onToggle?.(event.id))}
      >
        {event.completed ? '✓' : '📆'}
      </span>
      {event.time && <span className="chip-time">{event.time}</span>}
      <span className="chip-title">{event.title}</span>
    </div>
  );
}

function WeekCard({ item, onItemClick, onToggle, onDragStart, cardStyle, isContinuation }) {
  const compact = isCompactCard(cardStyle);
  const timeLabel = (item.time || item.endTime)
    ? `${item.time ?? ''}${item.endTime ? ` – ${item.endTime}` : ''}${item.endDate ? ` (~ ${item.endDate})` : ''}`
    : '';
  return (
    <div
      className={`week-card ${TYPE_COLOR[item.type]} ${item.completed ? 'week-card--done' : ''} ${item.status === 'cancelled' ? 'week-card--cancelled' : ''} ${isContinuation ? 'week-card--continuation' : ''} ${compact ? 'week-card--compact' : ''}`}
      style={cardStyle}
      title={compact && timeLabel ? `${item.title} · ${timeLabel}` : undefined}
      draggable
      onDragStart={(e) => onDragStart(e, item.id, item.type)}
      onClick={() => onItemClick(item)}
    >
      <div className="week-card-top">
        <button className="card-check"
          onClick={(e) => { e.stopPropagation(); onToggle(item.id); }}
          aria-label={item.completed ? '완료 취소' : '완료'}>
          {item.completed ? '✓' : '○'}
        </button>
        <span className="card-title">{isContinuation ? `↩ ${item.title}` : item.title}</span>
      </div>
      {!isContinuation && timeLabel && (
        <div className="card-time">⏰ {timeLabel}</div>
      )}
    </div>
  );
}

// 시작~종료 시간이 다 있는 할일은 일정처럼 그 시간만큼 길게 그린다.
// (예전엔 08:00–17:00 할일도 시작 칸에 짧은 카드로만 쌓여 언제까지인지 안 보였다)
// 자정을 넘기는 할일은 다음 날 칸에 이어 그리지 않으므로 제외.
const isRangedTodo = (i) =>
  i.type === 'todo' && !!i.time && !!i.endTime && i.endTime > i.time
  && !(i.endDate && i.endDate > i.date) && !isSpanTodo(i);

// 할일의 timeSlot 은 'all' 로 저장되므로, 위치를 계산할 땐 시간에서 구한 시간대로 바꿔 넘긴다
const asTimed = (i) => ({ ...i, type: 'schedule', timeSlot: getTimeSlotFromTime(i.time) });

// 시작 시간만 있는 할일이 긴 할일과 같은 칸에 있을 때의 카드 높이 (제목 + 시간 줄)
const POINT_TODO_PX = 48;
function todoCardStyle(item, span, slotKey) {
  const style = getCardStyle(asTimed(item), span, slotKey);
  return isRangedTodo(item) ? style : { ...style, height: Math.min(style.height, POINT_TODO_PX) };
}

// 각 날짜×슬롯의 span 수와 covered 여부를 미리 계산.
// 같은 날 안에서 스패닝 이벤트 두 개가 맞닿아 있으면(예: 아침~점심, 점심~저녁)
// 두 구간을 하나로 합쳐야 뒤 이벤트가 앞 이벤트의 칸 안에서 잘리지 않는다.
function useSpanData(items) {
  return useMemo(() => {
    const spanMap = {};
    const covered = new Set();
    const rangesByDate = {};

    items.forEach(raw => {
      if (!raw.time || (raw.type === 'todo' && !isRangedTodo(raw))) return;
      const item = raw.type === 'todo' ? asTimed(raw) : raw;
      // 다일 이벤트: 시작일에서 그날 마지막 줄(저녁)까지 span
      const endSlot = (item.endDate && item.endDate > item.date)
        ? TIME_SLOT_ORDER[TIME_SLOT_ORDER.length - 1]
        : item.endTime ? getEndTimeSlot(item.endTime) : null;
      if (!endSlot) return;
      const span = getSpanCount(item.timeSlot, endSlot);
      if (span <= 1) return;

      const startIdx = TIME_SLOT_ORDER.indexOf(item.timeSlot);
      const endIdx = startIdx + span - 1;
      (rangesByDate[item.date] ??= []).push([startIdx, endIdx]);
    });

    const applyRun = (date, [start, end]) => {
      const key = `${date}-${TIME_SLOT_ORDER[start]}`;
      spanMap[key] = end - start + 1;
      for (let i = start + 1; i <= end; i++) {
        covered.add(`${date}-${TIME_SLOT_ORDER[i]}`);
      }
    };

    Object.entries(rangesByDate).forEach(([date, ranges]) => {
      ranges.sort((a, b) => a[0] - b[0]);
      let run = null;
      ranges.forEach(([start, end]) => {
        if (run && start <= run[1]) {
          run[1] = Math.max(run[1], end);
        } else {
          if (run) applyRun(date, run);
          run = [start, end];
        }
      });
      if (run) applyRun(date, run);
    });

    return { spanMap, covered };
  }, [items]);
}

// 같은 칸에서 시간이 겹치는 카드들에 겹침 단계(col)를 매긴다.
// col 0 = 맨 아래(거의 전체 폭), col 1,2… = 위로 겹쳐 쌓이며 왼쪽으로 들여쓰기.
function layoutOverlaps(cards) {
  const geom = cards
    .map((c, i) => {
      const s = c.cardStyle || {};
      const top = typeof s.top === 'number' ? s.top : null;
      const height = typeof s.height === 'number' ? s.height : null;
      const positioned = top != null && height != null && !c.isContinuation;
      return { id: c.item.id, i, top, bottom: positioned ? top + height : null, positioned };
    })
    .filter(g => g.positioned);

  if (geom.length < 2) return {};
  geom.sort((a, b) => a.top - b.top || a.i - b.i);

  const result = {};
  let cluster = [];
  let clusterBottom = -Infinity;
  const flush = () => {
    if (cluster.length > 1) {
      const colEnds = [];
      const colOf = {};
      for (const g of cluster) {
        let placed = colEnds.findIndex(end => g.top >= end - 0.5);
        if (placed === -1) { colEnds.push(g.bottom); placed = colEnds.length - 1; }
        else colEnds[placed] = g.bottom;
        colOf[g.id] = placed;
      }
      const count = colEnds.length;
      if (count > 1) cluster.forEach(g => { result[g.id] = { col: colOf[g.id], count }; });
    }
    cluster = [];
    clusterBottom = -Infinity;
  };
  for (const g of geom) {
    if (cluster.length && g.top >= clusterBottom - 0.5) flush();
    cluster.push(g);
    clusterBottom = Math.max(clusterBottom, g.bottom);
  }
  flush();
  return result;
}

export default function WeeklyView({
  currentWeek, setCurrentWeek, items, getItemsForCell,
  onItemClick, onDayClick, onToggle, moveItem, filterType,
  habits, onToggleHabit, projects, onProjectClick,
  todoPanel,
  getGoogleEventsForDate, onToggleGoogleEvent,
  birthdays = [], onOpenBirthdays,
}) {
  const [dragOverCell, setDragOverCell] = useState(null);
  const [dragItemType, setDragItemType] = useState(null);
  const days = getWeekDays(currentWeek);
  const agendaRef = useRef(null);
  // 휴대폰 아젠다: 습관은 오늘만 다 보이고 다른 날은 '2/5' 한 줄로 접는다 — 7일 내내 펼치면 너무 길었다.
  // 눌러서 펼친 날짜만 기억한다 (화면을 나갔다 오면 다시 접힌다).
  const [openHabitDays, setOpenHabitDays] = useState({});
  const toggleHabitDay = (ds) => setOpenHabitDays(prev => ({ ...prev, [ds]: !prev[ds] }));
  const { today: todayKey } = useDayKeys();
  useScrollToToday(agendaRef, toDateString(currentWeek), todayKey);

  // 이 주에서 아직 완료 안 한 할일 → 날짜를 지워 할일 패널의 '미정'으로 (수동 버튼)
  const weekDateSet = new Set(days.map(d => toDateString(d)));
  const sweepTargets = items.filter(i =>
    i.type === 'todo' && !i.completed && i.date && weekDateSet.has(i.date)
  );
  const sweepCount = sweepTargets.length;
  const sweepWeekTodos = () => {
    if (sweepCount === 0) return;
    if (!window.confirm(`이 주의 미완료 할일 ${sweepCount}개를 '미정'으로 보낼까요?\n(날짜만 지워지고 할일은 그대로 남아요)`)) return;
    sweepTargets.forEach(i => moveItem(i.id, null, 'all'));
  };
  const { spanMap, covered } = useSpanData(items);

  // 시간을 정하지 않은 일정 · 여러 날 할일 → '전체' 행 막대. 같은 항목이 날마다 같은 줄에 오도록
  // 이 주에 걸친 막대들에 줄 번호(lane)를 미리 매긴다 (달력의 막대와 같은 방식).
  const weekFirst = toDateString(days[0]);
  const weekLast = toDateString(days[days.length - 1]);
  // 카테고리(시작일~마감 기한)도 전체 행 막대로 (종류 필터가 걸려 있으면 마감 칩처럼 숨긴다)
  const projectSpans = useMemo(() => (filterType ? [] : buildProjectSpans(projects)), [projects, filterType]);
  const spanLaneOf = useMemo(() => {
    const spans = [
      ...items.filter(i => isWeekBar(i) && (!filterType || i.type === filterType)),
      ...projectSpans,
    ]
      .filter(i => i.date <= weekLast && weekBarEnd(i) >= weekFirst)
      .sort((a, b) => a.date.localeCompare(b.date) || weekBarEnd(b).localeCompare(weekBarEnd(a)));
    const laneEnds = [];
    const laneOf = {};
    spans.forEach(it => {
      let lane = laneEnds.findIndex(end => end < it.date);
      const end = weekBarEnd(it);
      if (lane === -1) { laneEnds.push(end); lane = laneEnds.length - 1; }
      else laneEnds[lane] = end;
      laneOf[it.id] = lane;
    });
    return laneOf;
  }, [items, projectSpans, filterType, weekFirst, weekLast]);
  const deadlineMap = useMemo(() => buildDeadlineMap(projects, items), [projects, items]);
  // 🎂 생일 — 전체 행 맨 앞에. 종류 필터가 걸려 있으면 숨긴다 (월간 달력과 같은 규칙)
  const holidayMap = useHolidayMap([Number(weekFirst.slice(0, 4)), Number(weekLast.slice(0, 4))]);
  const birthdayMap = useMemo(
    () => (filterType ? {} : buildBirthdayMap(birthdays, [Number(weekFirst.slice(0, 4)), Number(weekLast.slice(0, 4))])),
    [birthdays, filterType, weekFirst, weekLast],
  );

  const prevWeek = () => { const d = new Date(currentWeek); d.setDate(d.getDate() - 7); setCurrentWeek(d); };
  const nextWeek = () => { const d = new Date(currentWeek); d.setDate(d.getDate() + 7); setCurrentWeek(d); };
  const goThisWeek = () => setCurrentWeek(getWeekStart(new Date()));

  const thisWeekStart = getWeekStart(new Date());
  const isCurrentWeek = toDateString(currentWeek) === toDateString(thisWeekStart);

  const handleDragStart = (e, itemId, itemType) => {
    e.dataTransfer.setData('itemId', String(itemId));
    e.dataTransfer.setData('itemType', itemType);
    setDragItemType(itemType);
  };

  const handleDragOver = (e, ds, slotKey) => {
    // 할일·시간 없는 일정은 전체 행에만, 시간 있는 일정은 시간대 칸에만 놓을 수 있다
    const allRowOnly = dragItemType === 'todo' || dragItemType === 'allday';
    if (allRowOnly && slotKey !== 'all') return;
    if (!allRowOnly && slotKey === 'all') return;
    e.preventDefault();
    setDragOverCell(`${ds}-${slotKey}`);
  };

  const handleDrop = (e, ds, slotKey) => {
    e.preventDefault();
    const id = Number(e.dataTransfer.getData('itemId'));
    const allRowOnly = dragItemType === 'allday' || e.dataTransfer.getData('itemType') === 'todo';
    if (allRowOnly && slotKey !== 'all') return;
    if (!allRowOnly && slotKey === 'all') return;
    moveItem(id, ds, slotKey);
    setDragOverCell(null); setDragItemType(null);
  };

  const handleDragEnd = () => { setDragOverCell(null); setDragItemType(null); };

  // 셀 렌더링 (슬롯 row 인덱스 포함)
  const renderCell = (ds, slotKey, rowNum, colNum) => {
    const cellKey = `${ds}-${slotKey}`;

    // 위 셀의 span에 가려진 경우 렌더링 스킵
    if (covered.has(cellKey)) return null;

    const span = spanMap[cellKey] || 1;

    // 기본 항목 + 스패닝으로 가려진 슬롯의 항목도 포함
    let allItems = getItemsForCell(ds, slotKey).filter(i => !filterType || i.type === filterType);
    // 스패닝 셀에 가려진 아래 슬롯의 할일(todo)은 위치 스타일이 없어 셀 상단으로 밀리므로
    // 슬롯 높이 + 시작 시각만큼 오프셋을 줘서 실제 시간대 위치에 배치한다.
    const spannedTodoGroups = [];
    const startIdx = TIME_SLOT_ORDER.indexOf(slotKey);
    // 긴 할일이 있는 칸에서는 시작 시간만 있는 할일도 제 시각 자리에 놓는다 (안 그러면 맨 위에 겹친다)
    const placeTodosByTime = slotKey !== 'all' && TIME_SLOT_ORDER.slice(startIdx, startIdx + span)
      .some(s => getItemsForCell(ds, s).some(i => isRangedTodo(i) && (!filterType || i.type === filterType)));
    if (span > 1) {
      let slotTop = SLOT_HEIGHTS[slotKey] + 1;
      // 여러 날에 걸친 일정은 모든 슬롯에서 '이어짐'으로 잡히므로, 스팬 셀에 슬롯 수만큼
      // 중복 추가되어 카드가 겹쳐 그려지고 React key 도 중복됐다 → id 기준으로 한 번만 담는다.
      const seenIds = new Set(allItems.map(x => x.id));
      for (let i = 1; i < span; i++) {
        const nextSlot = TIME_SLOT_ORDER[startIdx + i];
        const extra = getItemsForCell(ds, nextSlot).filter(x => !filterType || x.type === filterType);
        // 스케줄/교육 항목은 getCardStyle이 시간 기준으로 위치를 잡아준다
        const extraCards = extra.filter(x => (x.type !== 'todo' || placeTodosByTime) && !seenIds.has(x.id));
        extraCards.forEach(x => seenIds.add(x.id));
        allItems = [...allItems, ...extraCards];
        const todos = placeTodosByTime ? [] : extra.filter(x => x.type === 'todo');
        if (todos.length) {
          const minPx = Math.min(...todos.map(t => timeToSlotPx(t.time, nextSlot)));
          spannedTodoGroups.push({ top: slotTop + minPx, items: todos });
        }
        slotTop += SLOT_HEIGHTS[nextSlot] + 1;
      }
    }

    // 전체 행: 시간 없는 일정 막대는 따로 떼어 줄(lane)에 맞춰 맨 위에 그린다
    const spanLanes = [];
    if (slotKey === 'all') {
      allItems.filter(isWeekBar).forEach(it => { spanLanes[spanLaneOf[it.id] ?? 0] = it; });
      projectSpans.filter(p => p.date <= ds && p.endDate >= ds).forEach(p => { spanLanes[spanLaneOf[p.id] ?? 0] = p; });
      allItems = allItems.filter(i => !isWeekBar(i));
    }

    const isDragOver = dragOverCell === cellKey;
    const googleEvents = getGoogleEventsForDate?.(ds) ?? [];
    const googleAllDay = slotKey === 'all' ? googleEvents.filter(e => e.allDay) : [];
    const googleTimed = slotKey !== 'all'
      ? googleEvents.filter(e => !e.allDay && getTimeSlotFromTime(e.time) === slotKey)
      : [];

    return (
      <div
        key={cellKey}
        className={`wg-cell ${isDragOver ? 'wg-cell--drag-over' : ''} ${slotKey === 'all' ? 'wg-cell--all' : ''}`}
        style={{ gridRow: span > 1 ? `${rowNum} / span ${span}` : rowNum, gridColumn: colNum }}
        onDragOver={(e) => handleDragOver(e, ds, slotKey)}
        onDrop={(e) => handleDrop(e, ds, slotKey)}
        onDragLeave={() => setDragOverCell(null)}
        onDoubleClick={() => onDayClick(ds, slotKey)}
      >
        {/* 여러 날 일정 막대 (전체 행만) — 빈 줄은 자리만 차지해 옆 칸 막대와 높이를 맞춘다 */}
        {Array.from(spanLanes, (it, lane) => it
          ? <SpanChip key={`span-${it.id}`}
              slot={{ item: it, isStart: it.date === ds, isEnd: weekBarEnd(it) === ds,
                labeled: it.date === ds || ds === weekFirst }}
              onClick={(it) => (it._project ? onProjectClick?.(it._project) : onItemClick(it))} onToggle={onToggle}
              // 시작일 막대를 끌어 다른 날 전체 칸으로 옮긴다 (종료일은 moveItem 이 같은 간격으로 옮김)
              onDragStart={() => setDragItemType('allday')} />
          : <div key={`lane-${lane}`} className="chip chip--span chip--span-gap" aria-hidden="true">&nbsp;</div>
        )}

        {slotKey === 'all' && (birthdayMap[ds] ?? []).map(b => (
          <BirthdayChip key={`bd-${b.id}`} birthday={b} onClick={onOpenBirthdays} />
        ))}

        {/* 마감일 칩 (전체 행만). 막대로 그린 할일은 막대 끝이 곧 마감일이라 📕 칩을 또 찍지 않는다 */}
        {slotKey === 'all' && (deadlineMap[ds] ?? [])
          .filter(entry => !(entry.type === 'item' && isSpanTodo(entry.item)))
          .filter(entry => !(entry.type === 'project' && hasProjectSpan(entry.project)))
          .map(entry => (
          <div key={entry.key}
            className={`chip chip--deadline${entry.done ? ' chip--done' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (entry.type === 'item') onItemClick?.(entry.item);
              else onProjectClick?.(entry.project);
            }}
            title={`마감: ${entry.title}`}>
            <span className="chip-check" style={{ opacity: 1 }}>{DEADLINE_EMOJI[entry.type] ?? '🏁'}</span>
            <span className="chip-title">{entry.title}</span>
          </div>
        ))}

        {/* 구글 캘린더 종일 이벤트 (전체 행만) */}
        {googleAllDay.map(event => <GoogleAllDayChip key={event.id} event={event} onToggle={onToggleGoogleEvent} />)}

        {/* 구글 캘린더 시간 지정 이벤트 */}
        {googleTimed.map(event => (
          <GoogleWeekCard
            key={event.id}
            event={event}
            cardStyle={getCardStyle({ ...event, type: 'schedule', timeSlot: slotKey }, span, slotKey)}
            onToggle={onToggleGoogleEvent}
          />
        ))}

        {allItems.length === 0 && spanLanes.length === 0 && spannedTodoGroups.length === 0 && googleAllDay.length === 0 && googleTimed.length === 0
          ? <div className="wg-cell-empty" title="더블클릭으로 추가" />
          : (() => {
              const cards = allItems.map(item => {
                const isEndDayCont = slotKey !== 'all' && item.endDate === ds && item.date < ds;
                const isContSlot = !isEndDayCont && slotKey !== 'all'
                  && item.endDate && item.date < ds && item.endDate > ds;
                const isContinuation = isEndDayCont || isContSlot;
                let cardStyle;
                if (isEndDayCont) {
                  cardStyle = getEndDayCardStyle(item, slotKey);
                } else if (isContSlot) {
                  cardStyle = { position: 'absolute', top: 0, left: 4, right: 4, bottom: 0, opacity: 0.75 };
                } else if (item.type === 'todo' && placeTodosByTime) {
                  cardStyle = todoCardStyle(item, span, slotKey);
                } else {
                  cardStyle = slotKey !== 'all' ? getCardStyle(item, span, slotKey) : {};
                }
                return { item, isContinuation, cardStyle };
              });
              const overlap = layoutOverlaps(cards);
              return cards.map(({ item, isContinuation, cardStyle }) => {
                const ov = overlap[item.id];
                // 겹치는 카드는 좁은 컬럼으로 쪼개지 않고, 구글 캘린더처럼
                // 뒤 카드를 왼쪽에서 조금씩 들여쓰며 위로 겹쳐 쌓는다.
                // (오른쪽 끝은 그대로 두어 앞 카드가 거의 전체 폭을 유지)
                const finalStyle = ov
                  ? { ...cardStyle,
                      left: `calc(4px + (100% - 8px) * ${Math.min(ov.col * 0.16, 0.6)})`,
                      right: '4px',
                      width: 'auto',
                      zIndex: 2 + ov.col,
                      boxShadow: ov.col > 0 ? '-2px 0 6px rgba(0,0,0,0.10)' : undefined }
                  : cardStyle;
                return (
                  <WeekCard key={`${item.id}-${slotKey}`} item={item}
                    onItemClick={onItemClick} onToggle={onToggle}
                    onDragStart={handleDragStart}
                    isContinuation={isContinuation}
                    cardStyle={finalStyle} />
                );
              });
            })()
        }

        {spannedTodoGroups.map((g, gi) => (
          <div key={`sptodo-${gi}`} className="wg-spanned-todos"
            style={{ position: 'absolute', top: g.top, left: 4, right: 4 }}>
            {g.items.map(item => (
              <WeekCard key={`${item.id}-sptodo`} item={item}
                onItemClick={onItemClick} onToggle={onToggle}
                onDragStart={handleDragStart}
                cardStyle={{}} />
            ))}
          </div>
        ))}
      </div>
    );
  };

  // 그리드 행 번호: 1=헤더, 2=습관, 3=전체, 4=새벽, 5=아침, 6=점심, 7=저녁
  // 습관은 맨 아래에 있으면 스크롤해야 보여서 잘 안 챙기게 돼 요일 바로 아래에 둔다
  const HABIT_ROW = 2;
  const SLOT_ROW = { all: 3, dawn: 4, morning: 5, lunch: 6, evening: 7 };

  const renderHabitCell = (ds, colNum) => (
    <div
      key={`habit-${ds}`}
      className="wg-cell wg-cell--habit"
      style={{ gridRow: HABIT_ROW, gridColumn: colNum }}
      onDoubleClick={() => onDayClick(ds, 'all')}
    >
      {habits?.filter(h => habitAppliesToDate(h, ds)).map(habit => {
        const done = habit.completedDates.includes(ds);
        return (
          <div key={`habit-${habit.id}`}
            className={`habit-chip ${done ? 'habit-chip--done' : ''}`}
            style={done
              ? { background: habit.color, borderColor: habit.color, color: '#fff' }
              : { borderColor: habit.color, color: habit.color, background: habit.color + '14' }
            }
            onClick={(e) => { e.stopPropagation(); onToggleHabit?.(habit.id, ds); }}>
            {done ? '✓' : '○'} {habitChipLabel(habit, ds)}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="weekly-view" onDragEnd={handleDragEnd}>
      <div className="cal-nav">
        <button className="nav-btn" onClick={prevWeek}>‹</button>
        <div className="cal-title-group">
          <h2 className="cal-title">{formatWeekRange(currentWeek)}</h2>
          {!isCurrentWeek && <button className="today-btn" onClick={goThisWeek}>이번 주</button>}
          {sweepCount > 0 && (
            <button className="week-sweep-btn" onClick={sweepWeekTodos}>
              ↩ 미완료 {sweepCount}개 미정으로
            </button>
          )}
        </div>
        <button className="nav-btn" onClick={nextWeek}>›</button>
      </div>

      <div className="week-body">
        {/* 월간 달력과 같은 할일 패널 (지난·미정). 할일을 패널로 끌어오면 날짜가 지워져 미정이 된다 */}
        <TodoPanel
          {...todoPanel}
          onRowDragStart={(e, item) => handleDragStart(e, item.id, item.type)}
          canDrop={dragItemType === 'todo'}
          onDropItem={(id) => { moveItem(id, null, 'all'); setDragItemType(null); }}
        />

      <div className="week-grid-wrapper">
        <div className="week-grid">
          {/* 코너 */}
          <div className="wg-corner" style={{ gridRow: 1, gridColumn: 1 }} />

          {/* 요일 헤더 */}
          {days.map((day, i) => {
            const ds = toDateString(day); const today = isToday(day);
            const holiday = holidayLabel(holidayMap[ds]);
            const red = holiday || i === 6;
            return (
              <div key={ds} style={{ gridRow: 1, gridColumn: i + 2 }}
                className={`wg-day-header ${today ? 'wg-day-header--today' : ''} ${red ? 'wg-day-header--red' : i === 5 ? 'wg-day-header--sat' : ''}`}
                onClick={() => onDayClick(ds)} title={holiday || undefined}>
                <span className="wg-day-name">{DAY_NAMES_WEEK[i]}</span>
                <span className={`wg-day-num ${today ? 'today-num' : ''}`}>{day.getDate()}</span>
                {holiday && <span className="wg-holiday">{holiday}</span>}
              </div>
            );
          })}

          {/* 습관 행 */}
          <div className="wg-slot-label wg-slot-label--habit" style={{ gridRow: HABIT_ROW, gridColumn: 1 }}>
            <span className="slot-emoji">🔥</span>
            <span className="slot-name">습관</span>
          </div>
          {days.map((day, i) => renderHabitCell(toDateString(day), i + 2))}

          {/* 전체 행 (할일) */}
          <div className="wg-slot-label wg-slot-label--all" style={{ gridRow: SLOT_ROW.all, gridColumn: 1 }}>
            <span className="slot-emoji">📋</span>
            <span className="slot-name">전체</span>
            <span className="slot-range">할일</span>
          </div>
          {days.map((day, i) => renderCell(toDateString(day), 'all', SLOT_ROW.all, i + 2))}

          {/* 시간대 행 */}
          {TIME_SLOTS.map((slot) => {
            const rowNum = SLOT_ROW[slot.key];
            return (
              <Fragment key={slot.key}>
                <div className="wg-slot-label"
                  style={{ gridRow: rowNum, gridColumn: 1 }}>
                  <span className="slot-emoji">{slot.emoji}</span>
                  <span className="slot-name">{slot.label}</span>
                  <span className="slot-range">{slot.range}</span>
                </div>
                {days.map((day, i) => renderCell(toDateString(day), slot.key, rowNum, i + 2))}
              </Fragment>
            );
          })}

        </div>
      </div>

      {/* 모바일 전용: 요일별 아젠다 (그리드는 CSS로 숨김) */}
      <div className="week-agenda" ref={agendaRef}>
        {days.map((day, i) => {
          const ds = toDateString(day);
          const today = isToday(day);
          const dayDeadlines = deadlineMap[ds] ?? [];
          const dayBirthdays = birthdayMap[ds] ?? [];
          const agendaHoliday = holidayLabel(holidayMap[ds]);
          const googleEvents = getGoogleEventsForDate?.(ds) ?? [];
          const googleAllDay = googleEvents.filter(e => e.allDay);
          const allRow = getItemsForCell(ds, 'all').filter(it => !filterType || it.type === filterType);
          // 여러 날에 걸친 일정은 슬롯마다 '이어짐'으로 잡히는데,
          // 아젠다(모바일)에서는 같은 항목이 4줄로 중복돼 보이므로 하루에 한 번만 표시한다.
          const seenCont = new Set();
          const slotRows = TIME_SLOTS.map(slot => ({
            slot,
            slotItems: getItemsForCell(ds, slot.key)
              .filter(it => !filterType || it.type === filterType)
              .filter(it => {
                if (it.date === ds) return true;
                if (seenCont.has(it.id)) return false;
                seenCont.add(it.id);
                return true;
              }),
            slotGoogle: googleEvents.filter(e => !e.allDay && getTimeSlotFromTime(e.time) === slot.key),
          }));
          const dayHabits = habits?.filter(h => habitAppliesToDate(h, ds)) ?? [];
          const habitsOpen = today || !!openHabitDays[ds];
          const habitDone = dayHabits.filter(h => h.completedDates.includes(ds)).length;
          const hasAll = dayBirthdays.length > 0 || dayDeadlines.length > 0 || allRow.length > 0 || googleAllDay.length > 0;
          const isEmpty = !hasAll && !dayHabits.length
            && slotRows.every(r => !r.slotItems.length && !r.slotGoogle.length);

          return (
            <section key={ds} className={`agenda-day ${today ? 'agenda-day--today' : ''}`}>
              <header className="agenda-day-head" onClick={() => onDayClick(ds)}>
                <span className={`agenda-dow ${agendaHoliday || i === 6 ? 'sun' : i === 5 ? 'sat' : ''}`}>{DAY_NAMES_WEEK[i]}</span>
                <span className={`agenda-dnum ${today ? 'today-num' : ''} ${agendaHoliday || i === 6 ? 'agenda-dnum--red' : ''}`}>{day.getDate()}</span>
                {agendaHoliday && <span className="agenda-holiday">{agendaHoliday}</span>}
                {today && <span className="agenda-today-pill">오늘</span>}
                <button
                  className="agenda-add-btn"
                  onClick={(e) => { e.stopPropagation(); onDayClick(ds); }}
                  aria-label="이 날에 추가"
                >＋</button>
              </header>

              {isEmpty ? (
                <p className="agenda-empty">일정 없음</p>
              ) : (
                <div className="agenda-rows">
                  {dayHabits.length > 0 && (
                    <div className="agenda-row">
                      <span className="agenda-slot">습관</span>
                      <div className="agenda-chips agenda-chips--habit">
                        {!today && (
                          <button
                            type="button"
                            className={`agenda-habit-fold ${habitDone === dayHabits.length ? 'agenda-habit-fold--full' : ''}`}
                            onClick={() => toggleHabitDay(ds)}
                            aria-expanded={habitsOpen}
                            aria-label={`습관 ${dayHabits.length}개 중 ${habitDone}개 완료, ${habitsOpen ? '접기' : '펼치기'}`}
                          >
                            {habitDone}/{dayHabits.length} <span aria-hidden="true">{habitsOpen ? '▴' : '▾'}</span>
                          </button>
                        )}
                        {habitsOpen && dayHabits.map(habit => {
                          const done = habit.completedDates.includes(ds);
                          return (
                            <div
                              key={habit.id}
                              className={`habit-chip habit-chip--agenda ${done ? 'habit-chip--done' : ''}`}
                              style={done
                                ? { borderColor: '#E0E0E0', color: '#9CA3AF', background: '#F0F0F0' }
                                : { borderColor: habit.color, color: habit.color, background: habit.color + '14' }
                              }
                              onClick={(e) => { e.stopPropagation(); onToggleHabit?.(habit.id, ds); }}
                            >
                              {done ? '✓' : '○'} {habitChipLabel(habit, ds)}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {hasAll && (
                    <div className="agenda-row">
                      <span className="agenda-slot">전체</span>
                      <div className="agenda-chips">
                        {dayBirthdays.map(b => (
                          <BirthdayChip key={`bd-${b.id}`} birthday={b} onClick={onOpenBirthdays} />
                        ))}
                        {dayDeadlines.map(entry => (
                          <div
                            key={entry.key}
                            className={`chip chip--deadline${entry.done ? ' chip--done' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (entry.type === 'item') onItemClick?.(entry.item);
                              else onProjectClick?.(entry.project);
                            }}
                            title={`마감: ${entry.title}`}
                          >
                            <span className="chip-check" style={{ opacity: 1 }}>{DEADLINE_EMOJI[entry.type] ?? '🏁'}</span>
                            <span className="chip-title">{entry.title}</span>
                          </div>
                        ))}
                        {googleAllDay.map(event => (
                          <AgendaGoogleChip key={event.id} event={event} onToggle={onToggleGoogleEvent} />
                        ))}
                        {allRow.map(item => (
                          <AgendaItemChip key={item.id} item={item} dateStr={ds} onItemClick={onItemClick} onToggle={onToggle} />
                        ))}
                      </div>
                    </div>
                  )}

                  {slotRows.map(({ slot, slotItems, slotGoogle }) => (
                    (slotItems.length > 0 || slotGoogle.length > 0) && (
                      <div key={slot.key} className="agenda-row">
                        <span className="agenda-slot">{slot.label}</span>
                        <div className="agenda-chips">
                          {slotGoogle.map(event => (
                            <AgendaGoogleChip key={event.id} event={event} onToggle={onToggleGoogleEvent} />
                          ))}
                          {slotItems.map(item => (
                            <AgendaItemChip key={`${item.id}-${slot.key}`} item={item} dateStr={ds} onItemClick={onItemClick} onToggle={onToggle} />
                          ))}
                        </div>
                      </div>
                    )
                  ))}

                </div>
              )}
            </section>
          );
        })}
      </div>
      </div>
    </div>
  );
}
