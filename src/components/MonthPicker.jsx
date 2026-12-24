import { useState, useEffect, useRef } from 'react';
import { formatMonthYear } from '../utils/dateUtils';

// 달 제목을 누르면 뜨는 '연도 + 12달' 창 — 원하는 달로 한 번에 간다.
// ‹ › 만 있을 땐 7달 전을 보려면 일곱 번 눌러야 했다.
export default function MonthPicker({ value, onChange, suffix = '', extra }) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(value.getFullYear());
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const today = new Date();
  const toggle = () => {
    if (!open) setYear(value.getFullYear()); // 열 때마다 지금 보고 있는 해에서 시작
    setOpen(o => !o);
  };
  const pick = (m) => { onChange(new Date(year, m, 1)); setOpen(false); };

  return (
    <div className="month-picker" ref={wrapRef}>
      <button
        type="button"
        className="month-picker-title"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="다른 달로 바로 가기"
      >
        <h2 className="cal-title">{formatMonthYear(value)}{suffix}</h2>
        <span className="month-picker-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="month-picker-pop" role="dialog" aria-label="달 고르기">
          <div className="month-picker-year">
            <button type="button" className="nav-btn" onClick={() => setYear(y => y - 1)} aria-label="이전 해">‹</button>
            <span>{year}년</span>
            <button type="button" className="nav-btn" onClick={() => setYear(y => y + 1)} aria-label="다음 해">›</button>
          </div>
          <div className="month-picker-grid">
            {Array.from({ length: 12 }, (_, m) => {
              const isSel = year === value.getFullYear() && m === value.getMonth();
              const isNow = year === today.getFullYear() && m === today.getMonth();
              return (
                <button
                  key={m}
                  type="button"
                  className={`month-picker-cell${isSel ? ' month-picker-cell--sel' : ''}${isNow ? ' month-picker-cell--now' : ''}`}
                  onClick={() => pick(m)}
                  aria-current={isSel ? 'true' : undefined}
                >
                  {m + 1}월
                </button>
              );
            })}
          </div>
          {extra && (
            <button type="button" className="month-picker-extra" onClick={() => { setOpen(false); extra.onClick(); }}>
              {extra.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
