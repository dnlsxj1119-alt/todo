import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useDayKeys } from '../hooks/useDayKeys';
import { addDays, toDateString } from '../utils/dateUtils';
import MemoEditor from './MemoEditor';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';
import {
  MEMO_CATS, catRo, buildLearned, classifyMemo, memoWords, readMemoDate,
  firstReview, nextReview, reviewQueue, resolveLines, shortDate, SNOOZE_DAYS,
  TRASH_DAYS, trashDaysLeft, isBlank,
} from '../utils/memoRules';

// ✏️ 메모 — 앱을 열면 바로 적고, 규칙으로 나뉘고, 지난 메모가 하루 3개까지 다시 나온다.
// 할일로 분류한 메모의 체크 줄(날짜 없으면 '미정')과, 날짜를 정한 줄은 items 에 할일로 만들어 연결한다.
// 메모·줄을 지워도 할일은 지우지 않는다.

const CAT_ENTRIES = Object.entries(MEMO_CATS);
const PICKABLE = CAT_ENTRIES.filter(([k]) => k !== 'none');
const newLine = (t = '', c = null) => ({ id: crypto.randomUUID(), t, c, itemId: null });
// 할일 메모의 줄을 체크리스트로. 여러 줄이면 첫 줄은 제목('이번 주 할 것'), 나머지가 할일
const asTasks = lines => lines.map((l, i) => (!l.t || l.c !== null || l.g != null || (i === 0 && lines.length > 1)) ? l : { ...l, c: false });

export default function MemoView({ userId, store, items, onAddItem, onUpdateItem, onToggleItem, onDeleteItem, onMoveItem }) {
  const { memos, trash, ready, loaded, saveFailed, retrySave, getMemo, addMemo, updateMemo, deleteMemo } = store;
  const { today } = useDayKeys();
  const [openId, setOpenId] = useState(undefined); // undefined = 아직 고르지 않음
  const [wide] = useState(() => window.matchMedia('(min-width: 701px)').matches);
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [inTrash, setInTrash] = useState(false);   // 목록 자리에 휴지통을 보여 주는 중
  const [sheet, setSheet] = useState(null);        // { memoId, lineId? } 날짜 고르기
  const [linking, setLinking] = useState(() => new Set()); // 할일로 만드는 중인 줄 id
  const [toast, setToast] = useState(null);

  const itemsById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const resolved = useMemo(
    () => memos.map(m => ({ ...m, lines: resolveLines(m.lines, itemsById) })), [memos, itemsById]);
  const learned = useMemo(() => buildLearned(memos), [memos]);
  const { seen, queue } = useMemo(() => reviewQueue(resolved, today), [resolved, today]);
  const open = resolved.find(m => m.id === openId)
    ?? (openId === undefined && wide ? (resolved.find(m => m.pinned) ?? resolved[0]) : undefined);

  const toastTimer = useRef(null);
  const say = useCallback((text, undo) => {
    clearTimeout(toastTimer.current);
    setToast({ text, undo });
    toastTimer.current = setTimeout(() => setToast(null), 5000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // 줄을 할일로 만들어 연결한다. date 가 ''면 날짜 없는 할일(목록·달력 패널의 '미정').
  // 연결 표시(itemId)는 저장된 메모 쪽에 직접 적는다. 만든 할일 id 들을 돌려준다.
  const inFlight = useRef(new Set()); // 저장 중에 또 눌러 할일이 두 번 생기는 것 방지
  const linkLines = async (memoId, targets) => {
    const todo = targets.filter(({ line }) => !inFlight.current.has(line.id));
    todo.forEach(({ line }) => inFlight.current.add(line.id));
    setLinking(new Set(inFlight.current));
    const ids = [];
    for (const { line, date } of todo) {
      const done = !!line.c;
      const item = await onAddItem({
        type: 'todo', title: line.t.trim(), date, timeSlot: 'all',
        status: done ? 'done' : 'todo', completedAt: done ? new Date().toISOString() : null,
      });
      if (item) {
        ids.push(item.id);
        updateMemo(memoId, m => ({
          lines: m.lines.map(l => l.id === line.id ? { ...l, c: done, itemId: item.id } : l),
        }));
      }
      inFlight.current.delete(line.id);
      setLinking(new Set(inFlight.current));
    }
    return ids;
  };

  // 할일 메모의 체크 줄은 전부 진짜 할일로 만든다 (사용자: "할일로 누른 건 백로그로 가게").
  // itemId 가 이미 있으면 건너뛴다 — 목록에서 지운 할일을 메모가 되살리지 않게, 저장된 원본으로 본다.
  const linkTasks = (memoId) => {
    const memo = getMemo(memoId);
    if (memo?.category !== 'todo' || memo.deletedAt) return Promise.resolve([]);
    return linkLines(memoId, memo.lines
      .filter(l => l.c !== null && l.t.trim() && l.itemId == null)
      .map(line => ({ line, date: (!line.c && readMemoDate(line.t, today)) || '' })));
  };

  // picked: 사용자가 누른 분류. 안 눌렀으면 'none'(미분류)
  const quickSave = async (text, picked) => {
    const rec = classifyMemo(text, learned);
    const category = picked;
    const auto = category === 'none' || category === rec.category;
    const why = auto && category !== 'none' ? rec.why : '';
    let lines = text.split('\n').map(t => newLine(t.trim()));
    if (category === 'todo') lines = asTasks(lines);
    const memo = addMemo({ lines, category, why, auto, ...firstReview(category, today) });
    setFilter('');
    setQuery('');
    if (wide) setOpenId(memo.id);
    say(category === 'none' ? '미분류로 저장했습니다' : `${MEMO_CATS[category]}에 저장했습니다`);
    const made = await linkTasks(memo.id);
    if (made.length) say(madeText(lines, made.length));
  };
  const madeText = (lines, count) => {
    const dates = lines.filter(l => l.c === false).map(l => readMemoDate(l.t, today));
    if (count === 1) return dates[0] ? `달력 ${shortDate(dates[0], today)}에 할일로 넣었습니다` : '할일 목록의 미정에 넣었습니다';
    return `할일 ${count}개를 ${dates.every(Boolean) ? '달력' : dates.some(Boolean) ? '달력과 미정' : '할일 목록의 미정'}에 넣었습니다`;
  };

  const review = (memo, action, days) => {
    const undo = () => updateMemo(memo.id, {
      reviewStep: memo.reviewStep, reviewOn: memo.reviewOn, reviewedOn: memo.reviewedOn,
    });
    const patch = action === 'seen' ? nextReview(memo, today)
      : action === 'snooze' ? { reviewOn: addDays(today, days), reviewedOn: today }
        : { reviewOn: null, reviewedOn: today };
    updateMemo(memo.id, patch);
    say(patch.reviewOn ? `${shortDate(patch.reviewOn, today)}에 다시 보여 드립니다`
      : action === 'seen' ? '다 봤습니다. 이제 다시 나오지 않습니다'
        : '그만 보여 드립니다. 메모는 그대로 남아 있습니다', undo);
  };

  const latestDelete = useRef(onDeleteItem);
  latestDelete.current = onDeleteItem;
  const changeCategory = (memo, category) => {
    if (category === memo.category) return;
    const { category: c, auto, why, reviewStep, reviewOn } = memo;
    const rec = classifyMemo(memo.lines.map(l => l.t).join('\n'), learned);
    const asRecommended = category === 'none' || category === rec.category;
    const before = memos.find(m => m.id === memo.id).lines;
    updateMemo(memo.id, m => ({
      category, auto: asRecommended, why: asRecommended && category !== 'none' ? rec.why : '',
      lines: category === 'todo' ? asTasks(m.lines) : m.lines,
      ...firstReview(category, today),
    }));
    const learns = !asRecommended && memoWords(memo.lines[0]?.t).length > 0;
    const leftBehind = c === 'todo' && memo.lines.some(l => l.itemId != null);
    const text = `${catRo(category)} 바꿨습니다${leftBehind ? '. 만들어 둔 할일은 남아 있습니다' : learns ? '. 다음 추천에 반영합니다' : ''}`;
    const making = linkTasks(memo.id);
    // 되돌리면 이번에 만든 할일도 함께 없앤다
    const undo = async () => {
      const made = await making;
      updateMemo(memo.id, { category: c, auto, why, reviewStep, reviewOn, lines: before });
      made.forEach(id => latestDelete.current(id));
    };
    say(text, undo);
    making.then((made) => { if (made.length) say(madeText(getMemo(memo.id)?.lines ?? [], made.length), undo); });
  };

  const removeMemo = (id) => {
    const memo = memos.find(m => m.id === id);
    if (!memo) return;
    const linked = resolved.find(m => m.id === id).lines.some(l => l.itemId != null);
    updateMemo(id, { deletedAt: new Date().toISOString() });
    setOpenId(null);
    say(linked ? '휴지통으로 옮겼습니다. 만들어 둔 할일은 남아 있습니다' : '휴지통으로 옮겼습니다',
      () => { updateMemo(id, { deletedAt: null }); setOpenId(id); });
  };

  // 비운 메모는 나갈 때 알아서 치운다 (사용자 요청). 열 때 글이 있었으면 그 글째로 휴지통에 넣어 되살릴 수 있게 한다
  const settle = useRef(null);
  settle.current = ({ id, lines }) => {
    const memo = getMemo(id);
    if (!memo || memo.deletedAt || !isBlank(memo.lines)) return;
    if (isBlank(lines)) { deleteMemo(id); return; }
    updateMemo(id, { lines, deletedAt: new Date().toISOString() });
    say('내용을 모두 지운 메모를 휴지통으로 옮겼습니다', () => { updateMemo(id, { deletedAt: null }); setOpenId(id); });
  };
  const openedId = open?.id;
  useEffect(() => {
    if (!openedId) return;
    const opened = { id: openedId, lines: getMemo(openedId)?.lines ?? [] };
    return () => settle.current(opened);
  }, [openedId, getMemo]);

  const pickDate = (date) => {
    const memo = resolved.find(m => m.id === sheet.memoId);
    setSheet(null);
    if (!memo) return;
    if (!sheet.lineId) {
      updateMemo(memo.id, { reviewOn: date || null });
      return;
    }
    const line = memo.lines.find(l => l.id === sheet.lineId);
    if (!line) return;
    if (line.itemId != null) onMoveItem(line.itemId, date);
    else if (date) linkLines(memo.id, [{ line, date }]);
  };

  const sheetMemo = sheet && resolved.find(m => m.id === sheet.memoId);
  const sheetLine = sheet?.lineId && sheetMemo?.lines.find(l => l.id === sheet.lineId);

  return (
    <div className={`memo-view ${open ? 'memo-view--open' : ''}`}>
      {inTrash ? (
        <Trash memos={trash} itemsById={itemsById} onBack={() => setInTrash(false)}
          onRestore={(id) => { updateMemo(id, { deletedAt: null }); say('메모를 되살렸습니다'); }}
          onErase={ids => ids.forEach(id => deleteMemo(id))} />
      ) : (
      <section className="memo-side">
        <h1 className="memo-heading">메모</h1>
        {!ready && (
          <p className="memo-banner">
            메모를 저장할 테이블이 아직 없습니다. Supabase SQL Editor에서 20261228_memos.sql을 실행한 뒤 새로고침해 주세요.
          </p>
        )}
        {ready && saveFailed && (
          <p className="memo-banner" role="alert">
            저장하지 못한 메모가 있습니다. 이 기기에는 남아 있습니다.
            <button onClick={retrySave}>다시 저장</button>
          </p>
        )}
        <QuickInput userId={userId} disabled={!ready} autoFocus={wide} learned={learned} today={today} onSave={quickSave} />
        {!filter && !query && (
          <ReviewCard seen={seen} queue={queue} today={today} onOpen={setOpenId} onAction={review} />
        )}
        <div className="memo-chips" role="group" aria-label="분류로 보기">
          {[['', '전체'], ...CAT_ENTRIES].map(([k, label]) => (
            <button key={k} className="memo-chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {label} <span>{k ? memos.filter(m => m.category === k).length : memos.length}</span>
            </button>
          ))}
        </div>
        <input className="memo-search" type="search" placeholder="검색" aria-label="메모 검색"
          value={query} onChange={e => setQuery(e.target.value)} />
        <MemoList memos={resolved} filter={filter} query={query} today={today}
          openId={open?.id} loaded={loaded} onOpen={setOpenId} />
        {trash.length > 0 && (
          <button className="memo-trash-link" onClick={() => setInTrash(true)}>휴지통 <span>{trash.length}</span></button>
        )}
      </section>
      )}

      <section className="memo-main">
        {open ? (
          <MemoEditor key={open.id} memo={open} today={today} linking={linking} learned={learned}
            onBack={() => setOpenId(null)}
            onSave={updateMemo}
            onLeave={() => linkTasks(open.id)}
            onRenameItem={(id, title) => onUpdateItem(id, { title })}
            onToggleItem={onToggleItem}
            onCategory={k => changeCategory(open, k)}
            onDelete={() => removeMemo(open.id)}
            onPickLineDate={lineId => setSheet({ memoId: open.id, lineId })}
            onPickReview={() => setSheet({ memoId: open.id })}
            say={say} />
        ) : <p className="memo-empty">{memos.length ? '메모를 고르세요.' : '첫 메모를 적어 보세요.'}</p>}
      </section>

      {sheetMemo && (!sheet.lineId || sheetLine) && (
        <DateSheet today={today} line={sheetLine} value={sheetLine ? sheetLine.date : sheetMemo.reviewOn}
          onPick={pickDate} onClose={() => setSheet(null)} />
      )}
      {toast && (
        <div className="memo-toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button onClick={() => { toast.undo(); setToast(null); }}>되돌리기</button>}
        </div>
      )}
    </div>
  );
}

function QuickInput({ userId, disabled, autoFocus, learned, today, onSave }) {
  // 적다가 앱이 닫혀도 남게 기기에 적어 둔다 (공유 브라우저라 계정별로)
  const key = `memoDraft:${userId}`;
  const [text, setText] = useState(() => readStored(key) ?? '');
  const [picked, setPicked] = useState(null);   // 누른 분류. null = 미분류로 저장
  const [choosing, setChoosing] = useState(false); // '그 외'를 눌러 전체 분류를 펼친 상태
  const box = useRef(null);
  const trimmed = text.trim();
  const rec = classifyMemo(trimmed, learned);
  const hasRec = rec.category !== 'none';
  const date = picked === 'todo' && !trimmed.includes('\n') ? readMemoDate(trimmed, today) : null;
  const pick = k => setPicked(p => p === k ? null : k);
  // 추천이 아닌 분류를 골라 둔 상태면 접혀 있어도 무엇을 골랐는지 보여야 한다
  const shown = choosing ? PICKABLE
    : PICKABLE.filter(([k]) => k === picked || (hasRec && k === rec.category));

  const change = (v) => {
    setText(v);
    if (v) writeStored(key, v); else removeStored(key);
  };
  const save = () => {
    if (!trimmed || disabled) return;
    change('');
    setPicked(null);
    setChoosing(false);
    onSave(trimmed, picked ?? 'none');
    box.current?.focus();
  };
  return (
    <div className="memo-quick">
      <textarea ref={box} rows={2} autoFocus={autoFocus} value={text} aria-label="새 메모"
        placeholder="생각나는 대로 적기" onChange={e => change(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
        }} />
      {trimmed && (
        <div className="memo-chips memo-pick" role="group" aria-label="분류 고르기">
          {shown.map(([k, label]) => (
            <button key={k} className={`memo-chip ${hasRec && k === rec.category ? 'memo-chip--rec' : ''}`}
              aria-pressed={picked === k} title={hasRec && k === rec.category && rec.why ? `‘${rec.why}’ 때문에 추천` : undefined}
              onClick={() => pick(k)}>
              {hasRec && k === rec.category && <span>추천</span>} {label}
            </button>
          ))}
          <button className="memo-chip" aria-expanded={choosing} onClick={() => setChoosing(c => !c)}>
            {choosing ? '접기' : shown.length ? '그 외' : '분류 고르기'}
          </button>
        </div>
      )}
      <div className="memo-quick-foot">
        <p>
          {!trimmed ? '' : picked
            ? <><b>{MEMO_CATS[picked]}</b>에 저장{date ? `, 달력 ${shortDate(date, today)}` : picked === 'todo' && ', 할일 목록에도 추가'}</>
            : '고르지 않으면 미분류로 저장'}
        </p>
        <button className="memo-save" disabled={!trimmed || disabled} title="⌘/Ctrl + Enter" onClick={save}>저장</button>
      </div>
    </div>
  );
}

function ReviewCard({ seen, queue, today, onOpen, onAction }) {
  const memo = queue[0];
  const [snoozing, setSnoozing] = useState(null); // '미루기'를 눌러 며칠 뒤인지 고르는 중인 메모 id
  if (!memo) return seen ? <p className="memo-review memo-review--end">오늘 다시 볼 메모를 모두 봤습니다.</p> : null;
  const written = toDateString(new Date(memo.createdAt));
  return (
    <div className="memo-review">
      <h2>오늘 다시 볼 메모 <span>{seen + 1} / {seen + queue.length}</span></h2>
      <button className="memo-review-body" onClick={() => onOpen(memo.id)}>
        <strong>{memo.lines[0]?.t || '제목 없음'}</strong>
        <span className="memo-review-text">{memo.lines.slice(1).map(l => l.t).filter(Boolean).join(' ')}</span>
        <span className="memo-tag">{MEMO_CATS[memo.category]}, {shortDate(written, today)}에 적음</span>
      </button>
      {snoozing === memo.id ? (
        <div className="memo-review-actions memo-review-actions--snooze">
          {SNOOZE_DAYS.map(d => <button key={d} onClick={() => onAction(memo, 'snooze', d)}>{d}일 뒤</button>)}
          <button onClick={() => setSnoozing(null)}>취소</button>
        </div>
      ) : (
        <div className="memo-review-actions">
          <button onClick={() => onAction(memo, 'seen')}>봤어요</button>
          <button onClick={() => setSnoozing(memo.id)}>미루기</button>
          <button onClick={() => onAction(memo, 'stop')}>그만 보기</button>
        </div>
      )}
    </div>
  );
}

function MemoList({ memos, filter, query, today, openId, loaded, onOpen }) {
  const q = query.trim().toLowerCase();
  const shown = memos.filter(m => (!filter || m.category === filter)
    && (!q || m.lines.some(l => l.t.toLowerCase().includes(q))));
  if (!shown.length) {
    return <p className="memo-none">{!loaded ? '불러오는 중입니다.' : q ? '찾는 메모가 없습니다.' : filter ? '이 분류의 메모가 아직 없습니다.' : '아직 메모가 없습니다.'}</p>;
  }
  const yesterday = addDays(today, -1);
  const weekAgo = addDays(today, -7);
  const groupOf = (m) => {
    if (m.pinned) return '고정됨';
    const d = toDateString(new Date(m.createdAt));
    return d >= today ? '오늘' : d === yesterday ? '어제' : d >= weekAgo ? '지난 7일' : '이전';
  };
  return ['고정됨', '오늘', '어제', '지난 7일', '이전'].map((g) => {
    const rows = shown.filter(m => groupOf(m) === g);
    if (!rows.length) return null;
    return (
      <div key={g} className="memo-group">
        <h2>{g}</h2>
        <div className="memo-cards">
          {rows.map(m => (
            <button key={m.id} className={`memo-card ${m.id === openId ? 'memo-card--open' : ''}`} onClick={() => onOpen(m.id)}>
              <strong>{m.lines[0]?.t || '제목 없음'}</strong>
              <span><b className="memo-tag">{MEMO_CATS[m.category]}</b> {m.lines.slice(1).map(l => l.t).filter(Boolean).join(', ')}</span>
            </button>
          ))}
        </div>
      </div>
    );
  });
}

function Trash({ memos, itemsById, onBack, onRestore, onErase }) {
  const erase = (ids, question) => { if (window.confirm(`${question} 되살릴 수 없습니다.`)) onErase(ids); };
  return (
    <section className="memo-side">
      <button className="memo-trash-back" onClick={onBack}>‹ 메모</button>
      <h1 className="memo-heading">휴지통</h1>
      <p className="memo-trash-note">{memos.length ? `지운 메모는 ${TRASH_DAYS}일 동안 보관한 뒤 완전히 지웁니다.` : '휴지통이 비어 있습니다.'}</p>
      {memos.map((m) => {
        const [title, ...rest] = resolveLines(m.lines, itemsById).map(l => l.t);
        const name = title || rest.find(Boolean) || '제목 없음';
        return (
          <details key={m.id} className="memo-trash-card">
            <summary>
              <strong>{name}</strong>
              <span><b className="memo-tag">{trashDaysLeft(m.deletedAt)}일 남음</b> {rest.filter(Boolean).join(', ')}</span>
            </summary>
            <p>{rest.join('\n').trim() || '제목만 있는 메모입니다.'}</p>
            <div>
              <button onClick={() => onRestore(m.id)}>되살리기</button>
              <button className="memo-erase" onClick={() => erase([m.id], `‘${name}’ 메모를 완전히 지울까요?`)}>완전히 지우기</button>
            </div>
          </details>
        );
      })}
      {memos.length > 1 && (
        <button className="memo-trash-link memo-erase" onClick={() => erase(memos.map(m => m.id), `휴지통의 메모 ${memos.length}개를 모두 완전히 지울까요?`)}>휴지통 비우기</button>
      )}
    </section>
  );
}

function DateSheet({ today, line, value, onPick, onClose }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const saturday = addDays(today, (6 - new Date(today + 'T00:00').getDay()) || 7);
  const options = line
    ? [['오늘', today], ['내일', addDays(today, 1)], ['토요일', saturday]]
    : [['내일', addDays(today, 1)], ['일주일 뒤', addDays(today, 7)], ['한 달 뒤', addDays(today, 30)]];
  return (
    <div className="memo-sheet-back" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="memo-sheet" role="dialog" aria-modal="true" aria-label="날짜 정하기">
        <h2>{line ? line.t : '언제 다시 볼까요?'}</h2>
        {options.map(([label, ds]) => (
          <button key={label} onClick={() => onPick(ds)}>{label}<span>{Number(ds.slice(5, 7))}월 {Number(ds.slice(8))}일</span></button>
        ))}
        <label>다른 날짜
          <input type="date" value={value ?? ''} onChange={e => { if (e.target.value) onPick(e.target.value); }} />
        </label>
        {value && <button className="memo-sheet-clear" onClick={() => onPick('')}>{line ? '날짜 지우기' : '다시 보지 않기'}</button>}
        <button className="memo-sheet-close" onClick={onClose}>닫기</button>
      </div>
    </div>
  );
}
