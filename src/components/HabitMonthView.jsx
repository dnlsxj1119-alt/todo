import { toDateString, DAY_NAMES_WEEK } from '../utils/dateUtils';
import { habitAppliesToDate, isHabitPausedOn, isWeeklyHabit } from '../utils/habitStats';

// 습관 트래커의 '월간' 보기 — 습관마다 한 달치 달력 한 장.
// 주간 표는 7일만 보여서 '이번 달에 얼마나 했나', '어디서 끊겼나' 를 보려면 ‹ 를 여러 번 눌러야 했다.
// 주간 표와 같은 규칙: 해당 없는 날(평일 습관의 주말, 쉬는 기간)은 못 누르고, 나머지는 눌러서 체크/해제.

// 월요일 시작 격자. 다른 달 날짜는 빈칸(null) — 습관 달력에선 이웃 달 날짜가 체크처럼 보여 헷갈린다.
function monthCells(year, month) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() + 6) % 7; // 월=0 … 일=6
  const last = new Date(year, month + 1, 0).getDate();
  const cells = Array(lead).fill(null);
  for (let d = 1; d <= last; d++) cells.push(toDateString(new Date(year, month, d)));
  return cells;
}

// 이 달의 진행. 분모는 **오늘까지** 해당하는 날만 — 아직 오지 않은 날까지 넣으면 월초엔 늘 한 자릿수 % 다.
// 습관을 만들기 전 날도 뺀다(habitDayStats 와 같은 기준). 주 N회는 '안 한 날' 이 실패가 아니라 횟수만 센다.
function monthStats(habit, dates, todayStr) {
  const doneSet = new Set(habit.completedDates ?? []);
  const done = dates.filter(ds => doneSet.has(ds)).length;
  if (isWeeklyHabit(habit)) return { done, total: null };
  const total = dates.filter(ds =>
    ds <= todayStr && habitAppliesToDate(habit, ds) && (!habit.createdAt || habit.createdAt <= ds)
  ).length;
  // 분자도 같은 날들만 센다 — 미리 체크해 둔 미래 날짜까지 넣으면 '6/5일' 처럼 분모를 넘는다
  const doneSoFar = dates.filter(ds => ds <= todayStr && doneSet.has(ds) && habitAppliesToDate(habit, ds)
    && (!habit.createdAt || habit.createdAt <= ds)).length;
  return { done: doneSoFar, total, pct: total ? Math.round((doneSoFar / total) * 100) : null };
}

export default function HabitMonthView({ habits, month, freqLabel, onToggle, onEdit }) {
  const year = month.getFullYear();
  const mon = month.getMonth();
  const cells = monthCells(year, mon);
  const dates = cells.filter(Boolean);
  const todayStr = toDateString(new Date());

  return (
    <div className="hm-grid">
      {habits.map(habit => {
        const doneSet = new Set(habit.completedDates ?? []);
        const stats = monthStats(habit, dates, todayStr);
        const pausedNow = isHabitPausedOn(habit, todayStr);
        return (
          <section key={habit.id} className="hm-card" style={{ '--habit-color': habit.color }}>
            <button type="button" className="hm-head" onClick={() => onEdit(habit)} title="누르면 수정">
              <span className="habit-dot" style={{ background: habit.color }} />
              <span className="hm-title">{pausedNow ? '💤 ' : ''}{habit.title}</span>
              <span className="habit-freq-badge" style={{ color: habit.color, background: habit.color + '22' }}>
                {freqLabel(habit)}
              </span>
            </button>
            <div className="hm-stat">
              <b>{stats.done}</b>
              {stats.total === null ? '회' : `/${stats.total}일`}
              {stats.pct != null && <span className="hm-pct">{stats.pct}%</span>}
            </div>
            <div className="hm-cal">
              {DAY_NAMES_WEEK.map(n => <span key={n} className="hm-dow">{n}</span>)}
              {cells.map((ds, i) => {
                if (!ds) return <span key={`pad-${i}`} />;
                const applies = habitAppliesToDate(habit, ds);
                const done = doneSet.has(ds);
                const cls = [
                  'hm-day',
                  done ? 'hm-day--done' : '',
                  !applies ? 'hm-day--na' : '',
                  ds === todayStr ? 'hm-day--today' : '',
                  ds > todayStr ? 'hm-day--future' : '',
                ].filter(Boolean).join(' ');
                return (
                  <button key={ds} type="button" className={cls} disabled={!applies}
                    aria-pressed={done}
                    aria-label={`${Number(ds.slice(5, 7))}월 ${Number(ds.slice(8))}일 ${done ? '했음' : '안 함'}`}
                    onClick={() => onToggle(habit.id, ds)}>
                    {Number(ds.slice(8))}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
