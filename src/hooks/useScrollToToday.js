import { useLayoutEffect } from 'react';

// 휴대폰 주간 달력: 이번 주를 열면 오늘이 맨 위에 오게 스크롤해 둔다 (지난 요일은 위로 올리면 보인다).
// 데이터가 늦게 오면 위 요일들의 높이가 늘어 오늘이 밀리므로, 사용자가 화면을 만지기 전까지는 다시 맞춘다.
export function useScrollToToday(agendaRef, weekKey, todayKey) {
  useLayoutEffect(() => {
    const agenda = agendaRef.current;
    const scroller = agenda?.closest('.main-content');
    if (!scroller || !agenda.offsetParent) return; // PC 는 아젠다가 숨어 있다
    agenda.style.paddingBottom = '';
    const todayEl = agenda.querySelector('.agenda-day--today');
    if (!todayEl) { scroller.scrollTop = 0; return; }

    const nav = agenda.closest('.weekly-view').querySelector('.cal-nav');
    const align = () => {
      // 주말처럼 아래에 남은 요일이 적으면 끝까지 내려도 맨 위에 못 오니, 모자란 만큼만 아래를 비워 둔다
      const box = agenda.getBoundingClientRect();
      const pad = parseFloat(agenda.style.paddingBottom) || 0;
      const top = todayEl.getBoundingClientRect().top;
      const rest = box.bottom - pad - top;
      const room = scroller.clientHeight - nav.offsetHeight;
      agenda.style.paddingBottom = `${Math.max(0, Math.ceil(room - rest))}px`;
      scroller.scrollTop += top - scroller.getBoundingClientRect().top - nav.offsetHeight;
    };
    align();

    const ro = new ResizeObserver(align);
    ro.observe(agenda);
    const stop = () => ro.disconnect();
    const events = ['touchstart', 'pointerdown', 'wheel', 'keydown'];
    events.forEach(ev => window.addEventListener(ev, stop, { passive: true }));
    return () => {
      stop();
      events.forEach(ev => window.removeEventListener(ev, stop));
    };
  }, [agendaRef, weekKey, todayKey]);
}
