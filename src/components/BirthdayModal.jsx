import { useState, useEffect, useMemo, useRef } from 'react';
import { toDateString } from '../utils/dateUtils';
import {
  nextBirthdayDate, daysBetween, birthdayLabel, isValidMonthDay, parseBirthdayLines, lunarSupported,
} from '../utils/birthdays';

const EMPTY = { name: '', month: '', day: '', lunar: false };

function dday(n) {
  if (n === 0) return '오늘 🎉';
  if (n === 1) return '내일';
  return `D-${n}`;
}

// 🎂 생일 창 — 추가·수정·삭제 + 다가오는 순서 목록.
// 달력의 🎂 칩이나 헤더의 🎂 버튼으로 연다.
export default function BirthdayModal({ birthdays, ready, onAdd, onUpdate, onDelete, onClose }) {
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState(null);
  const [formError, setFormError] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [bulkFailed, setBulkFailed] = useState([]);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef(null);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const todayStr = toDateString(new Date());
  const rows = useMemo(() => birthdays
    .map(b => {
      const next = nextBirthdayDate(b, todayStr);
      return { b, next, left: next ? daysBetween(todayStr, next) : Infinity };
    })
    .sort((a, z) => a.left - z.left || a.b.name.localeCompare(z.b.name, 'ko')),
  [birthdays, todayStr]);

  const set = (k, v) => { setForm(f => ({ ...f, [k]: v })); setFormError(''); };
  const resetForm = () => { setForm(EMPTY); setEditingId(null); setFormError(''); };

  const submit = async (e) => {
    e.preventDefault();
    const name = form.name.trim();
    const month = Number(form.month);
    const day = Number(form.day);
    if (!name) { setFormError('이름을 적어 주세요.'); nameRef.current?.focus(); return; }
    if (!isValidMonthDay(month, day, form.lunar)) { setFormError('없는 날짜예요. 월·일을 확인해 주세요.'); return; }
    const data = { name, month, day, lunar: form.lunar };
    if (editingId != null) {
      onUpdate(editingId, data);
      resetForm();
      return;
    }
    setBusy(true);
    const n = await onAdd([data]);
    setBusy(false);
    if (n) { resetForm(); nameRef.current?.focus(); }
  };

  const startEdit = (b) => {
    setEditingId(b.id);
    setForm({ name: b.name, month: String(b.month), day: String(b.day), lunar: b.lunar });
    setFormError('');
    nameRef.current?.focus();
  };

  const submitBulk = async () => {
    const { ok, failed } = parseBirthdayLines(bulkText);
    setBulkFailed(failed);
    if (!ok.length) return;
    setBusy(true);
    const n = await onAdd(ok);
    setBusy(false);
    // 넣은 줄은 지우고, 못 읽은 줄만 남겨 고쳐서 다시 넣을 수 있게 한다
    if (n) setBulkText(failed.join('\n'));
  };

  const maxDay = form.lunar ? 30 : (form.month ? new Date(2024, Number(form.month), 0).getDate() : 31);

  return (
    <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal-panel" role="dialog" aria-modal="true" aria-label="생일">
        <div className="modal-header">
          <h2>🎂 생일</h2>
          <button className="modal-close" onClick={onClose} aria-label="닫기">✕</button>
        </div>

        <div className="modal-form">
          {!ready && (
            <div className="bd-notice">
              생일 테이블이 아직 없어요. <code>supabase/migrations/20261206_birthdays.sql</code> 을
              Supabase 대시보드 &gt; SQL Editor 에서 한 번 실행한 뒤 새로고침해 주세요.
            </div>
          )}

          <form className="bd-form" onSubmit={submit}>
            <input
              ref={nameRef}
              className="field-input bd-name"
              type="text"
              value={form.name}
              placeholder="이름"
              aria-label="이름"
              autoFocus
              onChange={(e) => set('name', e.target.value)}
            />
            <select className="field-input bd-num" value={form.month} aria-label="월"
              onChange={(e) => set('month', e.target.value)}>
              <option value="">월</option>
              {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}월</option>)}
            </select>
            <select className="field-input bd-num" value={form.day} aria-label="일"
              onChange={(e) => set('day', e.target.value)}>
              <option value="">일</option>
              {Array.from({ length: maxDay }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}일</option>)}
            </select>
            <label className="bd-lunar">
              <input type="checkbox" checked={form.lunar} onChange={(e) => set('lunar', e.target.checked)} />
              음력
            </label>
            <button type="submit" className="btn btn--primary bd-submit" disabled={busy}>
              {editingId != null ? '수정' : '추가'}
            </button>
            {editingId != null && (
              <button type="button" className="btn btn--ghost bd-submit" onClick={resetForm}>취소</button>
            )}
          </form>
          {formError && <div className="bd-error">{formError}</div>}
          {form.lunar && !lunarSupported() && (
            <div className="bd-error">이 브라우저는 음력 계산을 못 해서 음력 생일은 달력에 안 보여요.</div>
          )}

          <div>
            <button type="button" className="bd-bulk-toggle" onClick={() => setBulkOpen(o => !o)} aria-expanded={bulkOpen}>
              {bulkOpen ? '▾' : '▸'} 여러 명 한번에 넣기
            </button>
            {bulkOpen && (
              <div className="bd-bulk">
                <textarea
                  className="field-input field-textarea"
                  rows={5}
                  value={bulkText}
                  aria-label="여러 명 한번에 넣기"
                  placeholder={'한 줄에 한 명씩\n엄마 3/14\n아빠 음력 5/2\n민수 11월 20일'}
                  onChange={(e) => { setBulkText(e.target.value); setBulkFailed([]); }}
                />
                {bulkFailed.length > 0 && (
                  <div className="bd-error">못 읽은 줄 {bulkFailed.length}개: {bulkFailed.join(' / ')}</div>
                )}
                <button type="button" className="btn btn--primary" disabled={busy || !bulkText.trim()} onClick={submitBulk}>
                  한번에 추가
                </button>
              </div>
            )}
          </div>

          {rows.length === 0 ? (
            <p className="bd-empty">아직 적어 둔 생일이 없어요.</p>
          ) : (
            <ul className="bd-list">
              {rows.map(({ b, next, left }) => (
                <li key={b.id} className={`bd-row${left === 0 ? ' bd-row--today' : ''}${editingId === b.id ? ' bd-row--editing' : ''}`}>
                  <span className="bd-row-name">{b.name}</span>
                  <span className="bd-row-date" title={next ? `다음 생일: ${next}` : undefined}>
                    {birthdayLabel(b)}
                    {b.lunar && next && <span className="bd-row-solar"> → {Number(next.slice(5, 7))}/{Number(next.slice(8, 10))}</span>}
                  </span>
                  <span className={`bd-row-dday${left <= 7 ? ' bd-row-dday--soon' : ''}`}>{next ? dday(left) : '—'}</span>
                  <button type="button" className="bd-row-btn" onClick={() => startEdit(b)} aria-label={`${b.name} 수정`}>✎</button>
                  <button type="button" className="bd-row-btn"
                    onClick={() => { if (window.confirm(`${b.name} 생일을 지울까요?`)) { onDelete(b.id); if (editingId === b.id) resetForm(); } }}
                    aria-label={`${b.name} 삭제`}>✕</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
