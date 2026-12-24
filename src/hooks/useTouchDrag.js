import { useEffect, useRef } from 'react';

const HOLD_MS = 350;   // 이만큼 누르고 있으면 끌기 시작
const SLOP_PX = 10;    // 그 전에 이보다 움직이면 스크롤로 본다

// 터치 기기의 '꾹 눌러서 옮기기'. HTML5 드래그는 휴대폰 터치에서 제대로 동작하지 않아 직접 만든다.
// 끌 칩엔 data-drag-id / data-drag-from, 놓을 칸엔 data-drop-date 를 붙인다.
// 할일 패널의 행(data-drag-from="panel")을 끌 땐 .touch-drag-from-panel 이 붙어, 휴대폰에선 패널이 숨고 달력이 다 보인다.
// - onOver(date|null): 손가락 아래 칸이 바뀔 때 (원래 있던 칸이면 null)
// - onDrop(id, date): 다른 날짜 칸에 놓았을 때
export function useTouchDrag(rootRef, { enabled, onOver, onDrop }) {
  const cb = useRef({ onOver, onDrop });
  useEffect(() => { cb.current = { onOver, onDrop }; });

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) return;
    let drag = null; // { id, from, chip, x, y, timer, ghost, over, moved, scroller, scrollTop }

    const moveGhost = (x, y) => {
      // 손가락에 가리지 않게 살짝 위로, 화면 밖으로는 안 나가게
      const w = drag.ghost.offsetWidth;
      const left = Math.min(window.innerWidth - w - 4, Math.max(4, x - w / 2));
      drag.ghost.style.transform = `translate(${left}px, ${Math.max(4, y - 46)}px)`;
    };
    const setOver = (x, y) => {
      const cell = document.elementFromPoint(x, y)?.closest('[data-drop-date]');
      const date = cell && root.contains(cell) ? cell.dataset.dropDate : null;
      const over = date === drag.from ? null : date;
      if (over === drag.over) return;
      drag.over = over;
      cb.current.onOver(over);
    };
    const begin = () => {
      const ghost = document.createElement('div');
      ghost.className = 'touch-drag-ghost';
      ghost.textContent = drag.chip.querySelector('.chip-title, .card-title')?.textContent ?? '';
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      drag.chip.classList.add('chip--touch-dragging');
      moveGhost(drag.x, drag.y);
      if (drag.from === 'panel') {
        drag.scroller = root.closest('.main-content');
        drag.scrollTop = drag.scroller?.scrollTop ?? 0;
        root.classList.add('touch-drag-from-panel');
      }
      navigator.vibrate?.(15);
    };
    const finish = () => {
      if (!drag) return;
      clearTimeout(drag.timer);
      drag.chip.classList.remove('chip--touch-dragging');
      if (drag.ghost) {
        drag.ghost.remove();
        root.classList.remove('touch-drag-from-panel');
        if (drag.scroller) drag.scroller.scrollTop = drag.scrollTop; // 패널에서 보던 자리로
        cb.current.onOver(null);
      }
      drag = null;
    };

    const onStart = (e) => {
      finish();
      if (e.touches.length !== 1) return;
      const chip = e.target.closest?.('[data-drag-id]');
      if (!chip) return;
      const { clientX: x, clientY: y } = e.touches[0];
      drag = { id: chip.dataset.dragId, from: chip.dataset.dragFrom, chip, x, y, ghost: null, over: null };
      drag.timer = setTimeout(begin, HOLD_MS);
    };
    const onMove = (e) => {
      if (!drag) return;
      const { clientX: x, clientY: y } = e.touches[0];
      if (!drag.ghost) {
        if (Math.hypot(x - drag.x, y - drag.y) > SLOP_PX) finish();
        return;
      }
      e.preventDefault(); // 끄는 동안 화면·칸이 같이 스크롤되지 않게
      moveGhost(x, y);
      // 패널이 숨으면 손가락 밑에 바로 날짜 칸이 온다 — 누르기만 하고 떼도 옮겨지지 않게, 움직인 뒤부터 칸을 잡는다
      if (Math.hypot(x - drag.x, y - drag.y) > SLOP_PX) drag.moved = true;
      if (drag.moved) setOver(x, y);
    };
    const onEnd = (e) => {
      if (!drag) return;
      const { id, over, ghost } = drag;
      if (ghost) e.preventDefault(); // 손을 뗄 때 클릭으로 이어져 항목 창이 열리지 않게
      finish();
      if (ghost && over) cb.current.onDrop(id, over);
    };
    // 안드로이드는 길게 누르면 메뉴를 띄우며 터치를 끊는다
    const onMenu = (e) => { if (drag) e.preventDefault(); };

    root.addEventListener('touchstart', onStart, { passive: true });
    root.addEventListener('touchmove', onMove, { passive: false });
    root.addEventListener('touchend', onEnd, { passive: false });
    root.addEventListener('touchcancel', finish);
    root.addEventListener('contextmenu', onMenu);
    return () => {
      finish();
      root.removeEventListener('touchstart', onStart);
      root.removeEventListener('touchmove', onMove);
      root.removeEventListener('touchend', onEnd);
      root.removeEventListener('touchcancel', finish);
      root.removeEventListener('contextmenu', onMenu);
    };
  }, [rootRef, enabled]);
}
