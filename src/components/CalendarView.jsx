import { useState, useMemo, useRef } from 'react';
import { getMonthGrid, toDateString, isToday, DAY_NAMES } from '../utils/dateUtils';
import { buildDeadlineMap } from '../utils/deadlines';
import { buildProjectSpans, hasProjectSpan } from '../utils/projectSpans';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';
import { habitDayStats } from '../utils/habitStats';
import { buildBirthdayMap, birthdayLabel } from '../utils/birthdays';
import { holidayLabel } from '../utils/holidays';
import { useHolidayMap } from '../hooks/useHolidayMap';
import { useTouchDrag } from '../hooks/useTouchDrag';
import TodoPanel from './TodoPanel';
import MonthPicker from './MonthPicker';

// 터치만 되는 기기에선 브라우저의 HTML5 드래그를 끈다 — 길게 누르기를 가로채 useTouchDrag 가 끊긴다
const TOUCH_ONLY = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;

const TYPE_COLOR = {
  todo:      'chip--purple',
  education: 'chip--red',
  schedule:  'chip--green',
};

function ItemChip({ item, dateStr, onClick, onToggle, onDragStart }) {
  const timeEl = !item._isCont && item.time && <span className="chip-time">{item.time}</span>;
  const titleEl = <span className="chip-title">{item._isCont ? `↩ ${item.title}` : item.title}</span>;
  // 이어짐(↩) 칩은 시작일 칩을 끌어야 하므로 드래그 대상이 아니다
  const canDrag = !!onDragStart && !item._isCont;
  return (
    <div
      className={`chip ${TYPE_COLOR[item.type]} ${item.completed ? 'chip--done' : ''} ${item.status === 'cancelled' ? 'chip--cancelled' : ''} ${canDrag ? 'chip--draggable' : ''}`}
      onClick={(e) => { e.stopPropagation(); onClick(item); }}
      draggable={canDrag && !(TOUCH_ONLY && dateStr)}
      data-drag-id={canDrag && dateStr ? item.id : undefined}
      data-drag-from={canDrag ? dateStr : undefined}
      onDragStart={canDrag ? (e) => {
        e.dataTransfer.setData('itemId', String(item.id));
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(item);
      } : undefined}
      title={canDrag ? '드래그해서 날짜 옮기기' : undefined}
    >
      <span
        className="chip-check"
        onClick={(e) => { e.stopPropagation(); onToggle(item.id); }}
        role="checkbox"
        aria-checked={item.completed}
        tabIndex={0}
        onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onToggle(item.id))}
      >
        {item.completed ? '✓' : '○'}
      </span>
      {/* 완료된 항목은 좁은 화면에서 잘려도 제목이 먼저 보이도록 시간을 뒤로 보낸다 */}
      {item.completed ? <>{titleEl}{timeEl}</> : <>{timeEl}{titleEl}</>}
    </div>
  );
}

// 막대의 끝 날짜. 일정은 종료일, 할일은 마감일(할일엔 종료일 대신 '계획일 + 마감일'이 있다).
function spanEndOf(it) {
  return it.type === 'todo' ? it.dueDate : it.endDate;
}

// 여러 날에 걸친 항목(달력 전용). 🟢일정은 시작일~종료일, 할일은 계획일~마감일.
// 예전엔 할일을 뺐는데, 그러면 계획일 칸과 마감일 칸에만 따로 찍혀 '기간'이 안 보였다.
// 완료·취소한 항목은 막대로 안 그린다 — 막대는 줄을 맞추려고 늘 칸 맨 위에 와서,
// 끝낸 할일이 안 끝낸 것보다 위에 보였다. 끝낸 건 보통 칩처럼 칸 뒤쪽으로 보낸다.
function isSpanItem(it) {
  if (it.completed || it.status === 'cancelled') return false;
  const end = spanEndOf(it);
  return !!it.date && !!end && end > it.date;
}

// 칸마다 '↩ 제목' 칩을 따로 그리는 대신, 하나의 막대처럼 이어 그린다.
// 제목은 시작일과 **주가 바뀐 첫 칸**에만 붙인다(안 붙이면 다음 주 줄이 이름 없는 막대가 된다).
// 주간뷰 '전체' 행도 같은 막대를 쓴다.
// 카테고리(시작일~마감 기한) 막대도 같은 컴포넌트로 그린다: 체크 대신 🏁, 카테고리 색, 드래그 없음.
export function SpanChip({ slot, dateStr, onClick, onToggle, onDragStart }) {
  const { item, isStart, isEnd, labeled } = slot;
  const isProject = !!item._project;
  const canDrag = !!onDragStart && isStart && !isProject;
  const cls = [
    'chip', isProject ? 'chip--span-project' : TYPE_COLOR[item.type],
    item.completed ? 'chip--done' : '',
    item.status === 'cancelled' ? 'chip--cancelled' : '',
    'chip--span', isStart ? 'chip--span-start' : '', isEnd ? 'chip--span-end' : '',
    canDrag ? 'chip--draggable' : '',
  ].filter(Boolean).join(' ');
  const projectStyle = isProject && !item.completed
    ? { background: `${item.color}33`, color: item.color }
    : undefined;
  return (
    <div
      className={cls}
      style={projectStyle}
      onClick={(e) => { e.stopPropagation(); onClick(item); }}
      draggable={canDrag && !(TOUCH_ONLY && dateStr)}
      data-drag-id={canDrag && dateStr ? item.id : undefined}
      data-drag-from={canDrag ? dateStr : undefined}
      onDragStart={canDrag ? (e) => {
        e.dataTransfer.setData('itemId', String(item.id));
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(item);
      } : undefined}
      title={spanEndOf(item) ? `${item.title} (${item.date}~${spanEndOf(item)})` : item.title}
    >
      {labeled ? (
        <>
          {isProject ? (
            <span className="chip-check" style={{ opacity: 1 }} aria-hidden="true">🏁</span>
          ) : (
            <span
              className="chip-check"
              onClick={(e) => { e.stopPropagation(); onToggle(item.id); }}
              role="checkbox"
              aria-checked={item.completed}
              tabIndex={0}
              onKeyDown={(e) => e.key === ' ' && (e.preventDefault(), onToggle(item.id))}
            >
              {item.completed ? '✓' : '○'}
            </span>
          )}
          {item.time && <span className="chip-time">{item.time}</span>}
          <span className="chip-title">{item.title}</span>
        </>
      ) : (
        // 이어지는 칸은 글자 없이 막대만.
        // 높이가 제목 있는 칸과 정확히 같아야 이어져 보이므로,
        // 보이지 않는 체크 동그라미를 같이 넣어 같은 구조로 만든다.
        <>
          <span className="chip-check" style={{ visibility: 'hidden' }} aria-hidden="true">○</span>
          <span className="chip-title" style={{ textDecoration: 'none' }}>&nbsp;</span>
        </>
      )}
    </div>
  );
}

function GoogleEventChip({ event, onToggle }) {
  const timeEl = event.time && <span className="chip-time">{event.time}</span>;
  const titleEl = <span className="chip-title">{event.title}</span>;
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
      {event.completed ? <>{titleEl}{timeEl}</> : <>{timeEl}{titleEl}</>}
    </div>
  );
}

function timeMinutes(time) {
  if (!time) return Infinity;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

// 중요도는 1(낮음)/2(보통)/3(높음)만 유효, 그 외(옛 우선순위 값 등)는 '없음' — 목록 탭의 normPrio 와 같은 기준
function prioOf(item) {
  const n = Number(item.priority);
  return n === 1 || n === 2 || n === 3 ? n : 0;
}

// 앱 항목과 구글 이벤트를 한 줄에 섞어서 정렬
// 완료한 항목은 뒤로 → 중요도 높은 것 먼저(목록 탭과 같은 순서) → 시간순 (시간 없는 항목은 뒤로)
// 칸에 3개만 보이고 나머지는 '+N개 더보기'라서, 중요한 게 접힌 쪽에 묻히지 않게 한다.
// 구글 이벤트는 중요도가 없어 '없음'으로 친다.
function mergeByTime(items, googleEvents) {
  const tagged = [
    ...items.map(item => ({ kind: 'item', prio: prioOf(item), time: timeMinutes(item.time), done: !!item.completed, data: item })),
    ...googleEvents.map(event => ({ kind: 'google', prio: 0, time: timeMinutes(event.time), done: !!event.completed, data: event })),
  ];
  return tagged
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => (a.done - b.done) || (b.prio - a.prio) || (a.time - b.time) || (a.index - b.index));
}

// 마감 칩의 종류별 표시/클릭 대상: 카테고리 🏁 · 태스크 📌 · 할일 📕(목록의 마감일 칩과 같은 기호)
const DEADLINE_EMOJI = { task: '📌', item: '📕', project: '🏁' };

// 노션 페이지 주소. 링크만 여는 것이라 토큰·서버가 필요 없고, 기기마다 따로 저장한다
// (DB 컬럼을 안 늘리려고 localStorage. 기기를 바꾸면 다시 넣어야 한다)
const NOTION_URL_KEY = 'notionPageUrl';

function DeadlineChip({ entry, onProjectClick, onItemClick }) {
  return (
    <div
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
  );
}

// 🎂 생일 칩 — 해마다 같은 날에 뜬다. 누르면 생일 창이 열린다(완료 체크는 없다).
// 주간뷰도 같은 칩을 쓴다.
export function BirthdayChip({ birthday, onClick }) {
  return (
    <div
      className="chip chip--birthday"
      onClick={(e) => { e.stopPropagation(); onClick?.(birthday); }}
      title={`${birthday.name} 생일 (${birthdayLabel(birthday)})`}
    >
      <span className="chip-check" style={{ opacity: 1 }} aria-hidden="true">🎂</span>
      <span className="chip-title">{birthday.name}</span>
    </div>
  );
}

// 습관을 실제로 쓰기 시작한 날(사용자 지정). 그 전은 안 쓰던 기간이라 전부 0% 로 붉게 찍혀서 달성률을 비운다.
// 체크 기록으로 시작일을 추정해 봤지만 사용자가 원한 날과 안 맞아서 날짜로 못 박았다.
const HABIT_PCT_START = '2026-10-12';

export default function CalendarView({ currentMonth, setCurrentMonth, items = [], getItemsForDate, onItemClick, onDayClick, onDateNumClick, reflectionDates, onToggle, filterType, projects = [], onProjectClick, getGoogleEventsForDate, onToggleGoogleEvent, onMoveItem, habits = [], todoPanel, birthdays = [], onOpenBirthdays }) {
  const [expanded, setExpanded] = useState({});
  // '한 일 모두 보이기' — 켜면 어느 칸도 끝낸 할일을 '✓N'으로 접지 않는다. 기기별로 기억(localStorage)
  const [showAllDone, setShowAllDone] = useState(() => {
    try { return localStorage.getItem('cal-show-all-done') === '1'; } catch { return false; }
  });
  const toggleShowAllDone = () => {
    const next = !showAllDone;
    setShowAllDone(next);
    setExpanded({}); // 칸마다 따로 펼쳐 둔 것도 같이 정리해야 '모두 접기'가 정말 다 접힌다
    try { localStorage.setItem('cal-show-all-done', next ? '1' : '0'); } catch { /* 저장 못 해도 지금 화면엔 반영 */ }
  };
  const todayStr = toDateString(new Date());
  const [notionUrl, setNotionUrl] = useState(() => readStored(NOTION_URL_KEY) ?? '');
  const [editingNotion, setEditingNotion] = useState(false);
  const saveNotion = (raw) => {
    const url = (raw ?? '').trim();
    setNotionUrl(url);
    if (url) writeStored(NOTION_URL_KEY, url);
    else removeStored(NOTION_URL_KEY);
    setEditingNotion(false);
  };
  // 항목을 다른 날짜 칸으로 끌어다 옮기기 — PC 는 HTML5 드래그, 휴대폰은 꾹 눌러서(useTouchDrag)
  const [dragInfo, setDragInfo] = useState(null); // { id, from(날짜 또는 'panel'), type }
  const [dragOverDate, setDragOverDate] = useState(null);
  const endDrag = () => { setDragInfo(null); setDragOverDate(null); };
  const rootRef = useRef(null);
  useTouchDrag(rootRef, { enabled: !!onMoveItem, onOver: setDragOverDate, onDrop: onMoveItem });

  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  const grid = useMemo(() => getMonthGrid(year, month), [year, month]);

  const prevMonth = () => setCurrentMonth(new Date(year, month - 1, 1));
  const nextMonth = () => setCurrentMonth(new Date(year, month + 1, 1));
  const goToday = () => setCurrentMonth(new Date());

  const today = new Date();
  const isCurrentMonth = year === today.getFullYear() && month === today.getMonth();

  const setExpand = (key, mode) => setExpanded(prev => ({ ...prev, [key]: mode }));

  const VISIBLE_MAX = 3;

  const deadlineMap = useMemo(() => buildDeadlineMap(projects, items), [projects, items]);
  // 격자는 앞뒤 달 날짜까지 보여서 12월·1월 화면은 두 해에 걸친다
  const holidayMap = useHolidayMap(grid.map(g => g.date.getFullYear()));
  const birthdayMap = useMemo(
    () => buildBirthdayMap(birthdays, grid.map(g => g.date.getFullYear())),
    [birthdays, grid],
  );

  // 막대가 그 주의 모든 칸에서 **같은 높이**에 있어야 이어져 보인다.
  // 그래서 주(week)마다 줄(lane)을 배정하고, 그 줄이 비는 칸에는 같은 높이의 빈 자리를 넣는다.
  // (칸마다 칩 개수가 달라서, 그냥 섞어 두면 막대가 들쭉날쭉해진다)
  const spanLanes = useMemo(() => {
    const byDate = {};
    const spans = [
      ...(items ?? []).filter(isSpanItem).filter(it => !filterType || it.type === filterType),
      // 카테고리 기간 막대 — 종류 필터가 걸려 있으면 마감 칩과 마찬가지로 숨긴다
      ...(filterType ? [] : buildProjectSpans(projects)),
    ];
    const dayCount = (it) => Math.round((new Date(spanEndOf(it)) - new Date(it.date)) / 86400000);
    for (let w = 0; w * 7 < grid.length; w++) {
      const week = grid.slice(w * 7, w * 7 + 7).map(g => toDateString(g.date));
      if (!week.length) continue;
      const wStart = week[0];
      const wEnd = week[week.length - 1];
      const here = spans
        .filter(it => it.date <= wEnd && spanEndOf(it) >= wStart)
        // 먼저 시작한 것 · 긴 것이 위 줄로 (줄이 덜 갈라진다)
        .sort((a, b) => a.date.localeCompare(b.date)
          || dayCount(b) - dayCount(a)
          || String(a.id).localeCompare(String(b.id)));
      const lanes = [];
      here.forEach(it => {
        const from = it.date > wStart ? it.date : wStart;
        const to = spanEndOf(it) < wEnd ? spanEndOf(it) : wEnd;
        let li = lanes.findIndex(lane => lane.every(seg => seg.to < from || seg.from > to));
        if (li === -1) { lanes.push([]); li = lanes.length - 1; }
        lanes[li].push({ from, to, item: it });
      });
      week.forEach(ds => {
        const row = lanes.map(lane => {
          const seg = lane.find(x => x.from <= ds && x.to >= ds);
          if (!seg) return null;
          return {
            item: seg.item,
            isStart: seg.item.date === ds,
            isEnd: spanEndOf(seg.item) === ds,
            labeled: seg.from === ds,
          };
        });
        // 빈 자리는 '그 위의 막대 높이를 맞추기 위해서'만 필요하다.
        // 마지막 막대 뒤쪽의 빈 줄은 잘라내야, 막대가 없는 날의 칩이 괜히 밀려 내려가지 않는다.
        while (row.length && !row[row.length - 1]) row.pop();
        byDate[ds] = row;
      });
    }
    return byDate;
  }, [items, projects, grid, filterType]);

  return (
    <div className="calendar-view" ref={rootRef} onDragEnd={endDrag}>
      {/* Header */}
      <div className="cal-nav">
        <button className="nav-btn" onClick={prevMonth} aria-label="이전 달">‹</button>
        <div className="cal-title-group">
          <MonthPicker
            value={currentMonth}
            onChange={setCurrentMonth}
            // 휴대폰은 제목 줄이 두 줄로 넘쳐서 생일 버튼을 이 창 안으로 옮겼다 (PC 는 제목 줄에 그대로)
            extra={onOpenBirthdays && { label: '🎂 생일 관리', onClick: onOpenBirthdays }}
          />
          {!isCurrentMonth && <button className="today-btn" onClick={goToday}>오늘</button>}

          {/* 노션 페이지 — 한 번 누르면 바로 새 탭으로 열린다 (a 태그라 중간 단계가 없다) */}
          {editingNotion ? (
            <form
              className="cal-notion-form"
              onSubmit={(e) => { e.preventDefault(); saveNotion(e.currentTarget.elements.notionUrl.value); }}
            >
              <input
                name="notionUrl"
                id="cal-notion-url"
                type="url"
                autoFocus
                defaultValue={notionUrl}
                placeholder="https://www.notion.so/…"
                aria-label="노션 페이지 주소"
              />
              <button type="submit" className="cal-notion-ok">저장</button>
              <button type="button" className="cal-notion-cancel" onClick={() => setEditingNotion(false)}>취소</button>
            </form>
          ) : notionUrl ? (
            <span className="cal-notion-wrap">
              <a className="cal-notion" href={notionUrl} target="_blank" rel="noreferrer noopener">🔗 노션</a>
              <button className="cal-notion-edit" onClick={() => setEditingNotion(true)} aria-label="노션 주소 바꾸기">✎</button>
            </span>
          ) : (
            <button className="cal-notion" onClick={() => setEditingNotion(true)}>🔗 노션 연결</button>
          )}
          {onOpenBirthdays && (
            <button className="cal-notion cal-birthday-btn" onClick={onOpenBirthdays}>
              🎂 생일
            </button>
          )}
          {/* 휴대폰은 제목 줄이 좁아 '한 일'을 뺀 짧은 글자로 */}
          <button className="today-btn cal-done-toggle" onClick={toggleShowAllDone} aria-label={showAllDone ? '한 일 모두 접기' : '한 일 모두 보이기'}>
            ✓<span className="cal-done-toggle-long"> 한 일</span> 모두 {showAllDone ? '접기' : '보이기'}
          </button>
        </div>
        <button className="nav-btn" onClick={nextMonth} aria-label="다음 달">›</button>
      </div>

      <div className="cal-body">
        {/* 주간 일정과 같은 할일 패널 (지난·미정). 행을 날짜 칸에 놓으면 그 날로, 할일 칩을 패널에 놓으면 미정으로 */}
        {todoPanel && (
          <TodoPanel
            {...todoPanel}
            touchDrag={TOUCH_ONLY && !!onMoveItem}
            onRowDragStart={onMoveItem ? (e, item) => {
              e.dataTransfer.setData('itemId', String(item.id));
              e.dataTransfer.effectAllowed = 'move';
              setDragInfo({ id: item.id, from: 'panel', type: item.type });
            } : undefined}
            canDrop={!!onMoveItem && dragInfo?.type === 'todo'}
            onDropItem={(id) => { endDrag(); onMoveItem(id, ''); }}
          />
        )}
        <div className="cal-main">
      {/* Day headers */}
      <div className="cal-grid cal-grid--header">
        {DAY_NAMES.map((d, i) => (
          <div key={d} className={`cal-day-header ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}`}>{d}</div>
        ))}
      </div>

      {/* Date grid */}
      <div className="cal-grid cal-grid--body">
        {grid.map(({ date, isCurrentMonth }) => {
          const ds = toDateString(date);
          const laneRow = spanLanes[ds] ?? [];
          const allItems = getItemsForDate(ds)
            .filter(item => !filterType || item.type === filterType)
            // 여러 날 일정은 위쪽 막대 줄에서 따로 그린다
            .filter(item => !isSpanItem(item))
            .map(item => ({ ...item, _isCont: item.date !== ds }));
          const deadlines = filterType
            ? []
            : (deadlineMap[ds] ?? [])
              // 계획일~마감일 막대로 그린 할일은 막대 끝이 곧 마감일이라, 📕 마감 칩까지 찍으면 같은 칸에 두 번 나온다
              .filter(entry => !(entry.type === 'item' && isSpanItem(entry.item)))
              // 시작일~마감 기한 막대로 그린 카테고리도 마찬가지 (🏁 는 막대 제목에 붙는다)
              .filter(entry => !(entry.type === 'project' && hasProjectSpan(entry.project)))
              .sort((a, b) => (!!a.done - !!b.done));
          const googleEvents = filterType ? [] : (getGoogleEventsForDate?.(ds) ?? []);
          const combined = mergeByTime(allItems, googleEvents);
          const today = isToday(date);
          const isExpanded = expanded[ds];
          // 칸 안 순서: 남은 마감 → 항목·구글 일정(끝낸 건 뒤로) → 끝낸 마감.
          // 끝낸 것은 종류를 가리지 않고 전부 뒤쪽이어야 '+N개 더보기'에 안 끝낸 게 묻히지 않는다.
          // **지난 날**과 **아직 남은 게 있는 날** 칸의 끝낸 **할일** 칩을 접어 '✓N' 로 개수만 보여 준다 (누르면 펼쳐진다).
          // 끝낸 칩이 칸 자리를 먹으면 남은 할 일이 '+N개 더보기'에 묻힌다 — PC 도 칸당 칩 수가 정해져 있어 같이 접는다.
          // 끝낸 🟢일정·구글 일정·마감 칩은 접지 않는다 — 일정은 '언제 뭐가 있었나'라 그대로 보여야 한다.
          // 오늘·앞날인데 다 끝낸 칸은 전부 보인다.
          // 생일은 그 날의 '무슨 날인지'라 맨 위에. 종류 필터가 걸려 있으면 마감 칩처럼 숨긴다.
          const dayBirthdays = filterType ? [] : (birthdayMap[ds] ?? []);
          const openRows = [
            ...dayBirthdays.map(b => ({ kind: 'birthday', data: b })),
            ...deadlines.filter(d => !d.done).map(d => ({ kind: 'deadline', data: d })),
            ...combined.filter(entry => !entry.done),
          ];
          const foldDone = !showAllDone && (ds < todayStr || openRows.length > 0);
          const isDoneTodo = entry => entry.kind === 'item' && entry.data.type !== 'schedule';
          const doneKeepRows = [
            ...combined.filter(entry => entry.done && !(foldDone && isDoneTodo(entry))),
            ...deadlines.filter(d => d.done).map(d => ({ kind: 'deadline', data: d })),
          ];
          const doneTodoRows = foldDone ? combined.filter(entry => entry.done && isDoneTodo(entry)) : [];
          const rows = [...openRows, ...doneKeepRows];
          const totalCount = rows.length;
          // 막대는 항상 보여야 이어짐이 끊기지 않으므로, 나머지 칩이 쓸 자리에서 뺀다.
          // 단 카테고리 막대는 빼지 않는다 — 카테고리 두 개가 걸쳐 있으면 할일이 하나밖에 안 보였다.
          const itemLaneCount = laneRow.filter(slot => slot && !slot.item._project).length;
          const budget = Math.max(1, VISIBLE_MAX - itemLaneCount);
          // 펼침은 두 단계: '+N개 더보기'(expanded 'open')는 접지 않은 것만 다 펴고, '✓N'('all')을 눌러야 끝낸 할일까지 나온다.
          // 휴대폰에서 더보기만 눌러도 끝낸 할일이 섞여 나오면 접어 둔 의미가 없어서.
          const showDone = isExpanded === 'all';
          const visibleRows = isExpanded ? (showDone ? [...rows, ...doneTodoRows] : rows) : rows.slice(0, budget);
          const hidden = isExpanded ? 0 : totalCount - visibleRows.length;
          const mobileDone = showDone ? 0 : doneTodoRows.length;
          const canCollapse = totalCount > VISIBLE_MAX || doneTodoRows.length > 0;
          const dow = date.getDay();
          const holiday = holidayLabel(holidayMap[ds]);

          // 습관 달성률 — HABIT_PCT_START 부터 오늘까지만 (앞날은 잴 게 없다). 해당 습관이 없는 날도 비운다.
          // 달력을 볼 때마다 한 달 흐름이 보이게 날짜 옆에 작게. 100% 는 초록, 0% 는 붉게.
          const habitStat = (HABIT_PCT_START <= ds && ds <= todayStr) ? habitDayStats(habits, ds) : null;
          const habitPct = habitStat && habitStat.total > 0 ? Math.round(habitStat.done / habitStat.total * 100) : null;

          const isDragOver = dragOverDate === ds;

          return (
            <div
              key={ds}
              data-drop-date={ds}
              className={`cal-cell ${!isCurrentMonth ? 'cal-cell--other' : ''} ${today ? 'cal-cell--today' : ''} ${dow === 0 || holiday ? 'cal-cell--sun' : dow === 6 ? 'cal-cell--sat' : ''} ${isDragOver ? 'cal-cell--drag-over' : ''}`}
              onClick={() => onDayClick(ds)}
              onDragOver={onMoveItem ? (e) => {
                // 앱 항목을 끌고 있는 경우에만 드롭을 허용한다 (외부 드래그는 무시)
                if (!dragInfo || dragInfo.from === ds) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverDate !== ds) setDragOverDate(ds);
              } : undefined}
              onDragLeave={onMoveItem ? () => setDragOverDate(prev => (prev === ds ? null : prev)) : undefined}
              onDrop={onMoveItem ? (e) => {
                e.preventDefault();
                const rawId = e.dataTransfer.getData('itemId') || (dragInfo ? String(dragInfo.id) : '');
                const from = dragInfo?.from;
                endDrag();
                if (rawId && from !== ds) onMoveItem(rawId, ds);
              } : undefined}
            >
              <div className="cal-cell-head">
                <span
                  className={`cal-date-num ${today ? 'today-num' : ''} ${reflectionDates?.has(ds) ? 'cal-date-num--has-reflection' : ''}`}
                  onClick={(e) => { e.stopPropagation(); onDateNumClick?.(ds); }}
                  title="오늘의 회고 보기/작성"
                >
                  {date.getDate()}
                </span>
                {holiday && <span className="cal-holiday" title={holiday}>{holiday}</span>}
                {habitPct != null && (
                  <span
                    className={`cal-habit-pct ${habitPct === 100 ? 'cal-habit-pct--full' : habitPct === 0 ? 'cal-habit-pct--zero' : ''}`}
                    title={`습관 ${habitStat.done}/${habitStat.total}`}
                  >
                    {habitPct}%
                  </span>
                )}
              </div>
              <div className="chip-stack">
                {laneRow.map((slot, i) => (slot
                  ? <SpanChip
                      key={`span-${slot.item.id}`}
                      slot={slot}
                      dateStr={ds}
                      onClick={(it) => (it._project ? onProjectClick?.(it._project) : onItemClick(it))}
                      onToggle={onToggle}
                      onDragStart={onMoveItem ? (it) => setDragInfo({ id: it.id, from: ds, type: it.type }) : undefined}
                    />
                  : <div key={`lane-${i}`} className="chip chip--span chip--span-gap" aria-hidden="true">&nbsp;</div>
                ))}
                {visibleRows.map(entry => (
                  entry.kind === 'birthday'
                    ? <BirthdayChip key={`bd-${entry.data.id}`} birthday={entry.data} onClick={onOpenBirthdays} />
                    : entry.kind === 'deadline'
                    ? <DeadlineChip
                        key={entry.data.key}
                        entry={entry.data}
                        onProjectClick={onProjectClick}
                        onItemClick={onItemClick}
                      />
                    : entry.kind === 'google'
                    ? <GoogleEventChip key={`${entry.data.id}-${ds}`} event={entry.data} onToggle={onToggleGoogleEvent} />
                    : <ItemChip
                        key={`${entry.data.id}-${ds}`}
                        item={entry.data}
                        dateStr={ds}
                        onClick={onItemClick}
                        onToggle={onToggle}
                        onDragStart={onMoveItem ? (it) => setDragInfo({ id: it.id, from: ds, type: it.type }) : undefined}
                      />
                ))}
                {(hidden > 0 || mobileDone > 0) && (
                  <div className="show-more-row">
                    {hidden > 0 && (
                      <button className="show-more-btn" onClick={(e) => { e.stopPropagation(); setExpand(ds, 'open'); }}>
                        +{hidden}개 더보기
                      </button>
                    )}
                    {mobileDone > 0 && (
                      <button
                        className="show-more-btn show-more-btn--done"
                        onClick={(e) => { e.stopPropagation(); setExpand(ds, 'all'); }}
                        aria-label={`완료 ${mobileDone}개 보기`}
                      >
                        ✓{mobileDone}
                      </button>
                    )}
                  </div>
                )}
                {isExpanded && canCollapse && (
                  <button
                    className="show-more-btn"
                    onClick={(e) => { e.stopPropagation(); setExpand(ds, null); }}
                  >
                    접기
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
        </div>
      </div>
    </div>
  );
}
