import { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { useDayKeys } from '../hooks/useDayKeys';
import { addDays, toDateString } from '../utils/dateUtils';
import MemoEditor from './MemoEditor';
import { Icon } from './MemoIcons';
import { EditorState } from 'prosemirror-state';
import { linesToDoc, docToLines } from '../utils/memoDoc';
import { createMemoView } from '../utils/memoEditing';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';
import {
  MEMO_CATS, catRo, buildLearned, classifyMemo, memoWords, readMemoDate,
  firstReview, nextReview, reviewQueue, resolveLines, shortDate, SNOOZE_DAYS,
  TRASH_DAYS, trashDaysLeft, isBlank,
} from '../utils/memoRules';

// ✏️ 메모 — 앱을 열면 바로 적고, 규칙으로 나뉘고, 지난 메모가 하루 3개까지 다시 나온다.
// 할일로 분류한 메모는 메모 하나가 할일 하나(제목, 날짜 없으면 '미정'). 체크 줄도 날짜를 정하면 따로 할일이 된다.
// 메모·줄을 지워도 할일은 지우지 않는다.

const CAT_ENTRIES = Object.entries(MEMO_CATS);
const PICKABLE = CAT_ENTRIES.filter(([k]) => k !== 'none');
const newLine = (t = '', c = null) => ({ id: crypto.randomUUID(), t, c, itemId: null });
const isPlain = l => l.c == null && l.g == null;
// 카드에 보일 제목과 나머지. 체크박스·토글로 시작한 메모는 제목 줄이 비어 있어 글이 있는 첫 줄을 쓴다
const cardText = (lines) => {
  const [title = '제목 없음', ...rest] = lines.map(l => l.t).filter(t => t.trim());
  return { title, rest };
};
// 할일 메모가 목록에 올라갈 때 대표가 되는 줄 — 글이 있는 첫 줄(보통 제목)
const mainLine = lines => lines.find(l => l.t.trim() && l.g == null);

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

  // 할일 메모는 메모 하나를 할일 하나로 만든다. 처음엔 줄마다 만들었는데 너무 많아졌다 (사용자 요청).
  // 이미 연결된 줄이 있으면 새로 만들지 않는다 — 목록에서 지운 할일이나 예전에 줄마다 만든 메모 때문에. 저장된 원본으로 본다.
  const linkTask = async (memoId, fresh = false) => {
    const memo = getMemo(memoId);
    if (memo?.category !== 'todo' || memo.deletedAt) return;
    if (!fresh && memo.lines.some(l => l.itemId != null)) return;
    const line = mainLine(memo.lines);
    if (!line || line.itemId != null) return;
    const date = readMemoDate(line.t, today) || '';
    const [id] = await linkLines(memoId, [{ line, date }]);
    if (id == null) return;
    if (getMemo(memoId)?.category !== 'todo') { unlinkTasks(memoId, [id]); return; } // 만드는 사이에 분류를 바꿨다
    return { id, text: date ? `달력 ${shortDate(date, today)}에 할일로 넣었습니다` : '할일 목록의 미정에 넣었습니다' };
  };

  // 메모의 할일을 목록에서 빼고 보통 줄로 돌린다
  const latestItems = useRef(null);
  latestItems.current = { onDeleteItem, itemsById };
  const unlinkTasks = (memoId, ids) => {
    const { itemsById: byId, onDeleteItem: remove } = latestItems.current;
    updateMemo(memoId, m => ({
      lines: m.lines.map(l => ids.includes(l.itemId)
        ? { ...l, itemId: null, c: l !== mainLine(m.lines) && byId.get(l.itemId)?.completed ? true : null } : l),
    }));
    ids.forEach(id => remove(id));
  };

  // picked: 사용자가 누른 분류. 안 눌렀으면 'none'(미분류)
  const quickSave = async (typed, picked) => {
    const text = typed.map(l => l.t).join('\n').trim();
    const rec = classifyMemo(text, learned);
    const category = picked;
    const auto = category === 'none' || category === rec.category;
    const why = auto && category !== 'none' ? rec.why : '';
    // 메모의 맨 윗줄은 제목이라 체크박스·토글이 될 수 없다 — 그걸로 시작했으면 빈 제목을 둔다
    const lines = [...(isPlain(typed[0]) ? [] : [newLine()]), ...typed.map(l => ({ ...l, itemId: null }))];
    const memo = addMemo({ lines, category, why, auto, ...firstReview(category, today) });
    setFilter('');
    setQuery('');
    if (wide) setOpenId(memo.id);
    say(category === 'none' ? '미분류로 저장했습니다' : `${MEMO_CATS[category]}에 저장했습니다`);
    const made = await linkTask(memo.id);
    if (made) say(made.text);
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

  const changeCategory = (memo, category) => {
    if (category === memo.category) return;
    const { category: c, auto, why, reviewStep, reviewOn } = memo;
    const rec = classifyMemo(memo.lines.map(l => l.t).join('\n'), learned);
    const asRecommended = category === 'none' || category === rec.category;
    const before = memos.find(m => m.id === memo.id).lines;
    // 할일에서 다른 분류로 바꾸면 목록에서도 뺀다. 예전에 줄마다 만든 메모는 그 할일을 모두 뺀다
    const main = mainLine(before);
    const linkedIds = c !== 'todo' ? [] : main?.itemId != null ? [main.itemId] : before.map(l => l.itemId).filter(id => id != null);
    const removed = linkedIds.map(id => itemsById.get(id)).filter(Boolean);
    updateMemo(memo.id, {
      category, auto: asRecommended, why: asRecommended && category !== 'none' ? rec.why : '',
      ...firstReview(category, today),
    });
    if (linkedIds.length) unlinkTasks(memo.id, linkedIds);
    const learns = !asRecommended && memoWords(memo.lines[0]?.t).length > 0;
    const text = removed.length ? `${catRo(category)} 바꾸고 할일 목록에서 뺐습니다`
      : `${catRo(category)} 바꿨습니다${learns ? '. 다음 추천에 반영합니다' : ''}`;
    const making = category === 'todo' ? linkTask(memo.id, true) : Promise.resolve();
    // 되돌리면 이번에 만든 할일은 없애고, 뺀 할일은 다시 만든다
    const undo = async () => {
      const made = await making;
      const again = new Map();
      for (const { id, ...item } of removed) {
        const back = await onAddItem(item);
        if (back) again.set(id, back.id);
      }
      updateMemo(memo.id, {
        category: c, auto, why, reviewStep, reviewOn,
        lines: before.map(l => again.has(l.itemId) ? { ...l, itemId: again.get(l.itemId) } : l),
      });
      if (made) latestItems.current.onDeleteItem(made.id);
    };
    say(text, undo);
    making.then((made) => { if (made) say(made.text, undo); });
  };

  const removeMemo = (id) => {
    const memo = memos.find(m => m.id === id);
    if (!memo) return;
    const linked = resolved.find(m => m.id === id).lines.some(l => l.itemId != null);
    const wasOpen = id === openedId; // 목록에서 밀어서 지울 때는 열어 둔 다른 메모를 닫지 않는다
    updateMemo(id, { deletedAt: new Date().toISOString() });
    if (wasOpen) setOpenId(null);
    say(linked ? '휴지통으로 옮겼습니다. 만들어 둔 할일은 남아 있습니다' : '휴지통으로 옮겼습니다',
      () => { updateMemo(id, { deletedAt: null }); if (wasOpen) setOpenId(id); });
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
          openId={open?.id} loaded={loaded} onOpen={setOpenId}
          onPin={m => updateMemo(m.id, { pinned: !m.pinned })} onDelete={removeMemo} />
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
            onLeave={() => linkTask(open.id)}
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

// 적다 만 글. 예전에 글상자로 적던 때의 것은 그냥 글이다
function readDraft(stored) {
  try {
    const lines = JSON.parse(stored);
    if (Array.isArray(lines) && lines.length && lines.every(l => typeof l?.t === 'string')) return lines;
  } catch { /* 글로 읽는다 */ }
  return (stored ?? '').split('\n').map(t => newLine(t));
}

function QuickInput({ userId, disabled, autoFocus, learned, today, onSave }) {
  // 적다가 앱이 닫혀도 남게 기기에 적어 둔다 (공유 브라우저라 계정별로)
  const key = `memoDraft:${userId}`;
  const [lines, setLines] = useState(() => readDraft(readStored(key)));
  const [picked, setPicked] = useState(null);   // 누른 분류. null = 미분류로 저장
  const [choosing, setChoosing] = useState(false); // '그 외'를 눌러 전체 분류를 펼친 상태
  const host = useRef(null);
  const viewRef = useRef(null);
  const text = lines.map(l => l.t).join('\n');
  const trimmed = text.trim();
  const rec = classifyMemo(trimmed, learned);
  const hasRec = rec.category !== 'none';
  const date = picked === 'todo' ? readMemoDate(trimmed.split('\n')[0], today) : null;
  const pick = k => setPicked(p => p === k ? null : k);
  // 추천이 아닌 분류를 골라 둔 상태면 접혀 있어도 무엇을 골랐는지 보여야 한다
  const shown = choosing ? PICKABLE
    : PICKABLE.filter(([k]) => k === picked || (hasRec && k === rec.category));

  const save = () => {
    if (!trimmed || disabled) return;
    // 앞뒤 빈 줄은 뺀다
    const blank = l => isPlain(l) && !l.t.trim();
    const from = lines.findIndex(l => !blank(l));
    const to = lines.findLastIndex(l => !blank(l));
    const view = viewRef.current;
    // 상태를 새로 만들어 되돌리기 기록도 비운다 — ⌘Z 로 저장한 글이 돌아와 두 번 저장되지 않게
    view.updateState(EditorState.create({ doc: linesToDoc([]), plugins: view.state.plugins }));
    removeStored(key);
    setLines(docToLines(view.state.doc));
    setPicked(null);
    setChoosing(false);
    onSave(lines.slice(from, to + 1), picked ?? 'none');
    view.focus();
  };
  const latest = useRef(null);
  latest.current = { save, lines, today };
  useLayoutEffect(() => {
    const view = createMemoView(host.current, {
      lines: latest.current.lines, first: 0, label: '새 메모',
      info: () => ({ live: new Map(), linking: new Set(), today: latest.current.today }),
      onModEnter: () => latest.current.save(),
      onChange: (state, tr) => {
        if (!tr.docChanged) return;
        const next = docToLines(state.doc);
        setLines(next);
        if (next.length > 1 || next[0].t || !isPlain(next[0])) writeStored(key, JSON.stringify(next)); else removeStored(key);
      },
    });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => view.destroy();
  }, [key, autoFocus]);
  return (
    <div className="memo-quick">
      <div ref={host} className={`memo-quick-doc ${lines.length === 1 && !lines[0].t && isPlain(lines[0]) ? 'memo-quick-doc--blank' : ''}`} />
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
  const { title, rest } = cardText(memo.lines);
  return (
    <div className="memo-review">
      <h2>오늘 다시 볼 메모 <span>{seen + 1} / {seen + queue.length}</span></h2>
      <button className="memo-review-body" onClick={() => onOpen(memo.id)}>
        <strong>{title}</strong>
        <span className="memo-review-text">{rest.join(' ')}</span>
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

function MemoList({ memos, filter, query, today, openId, loaded, onOpen, onPin, onDelete }) {
  const [swiped, setSwiped] = useState(null); // 옆으로 밀어 버튼이 나온 메모 id — 한 번에 하나만
  useEffect(() => {
    if (!swiped) return;
    const close = e => { if (!e.target.closest?.('.memo-swipe--open')) setSwiped(null); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [swiped]);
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
            <SwipeCard key={m.id} memo={m} current={m.id === openId} swiped={m.id === swiped}
              onSwipe={on => setSwiped(on ? m.id : null)} onOpen={onOpen} onPin={onPin} onDelete={onDelete} />
          ))}
        </div>
      </div>
    );
  });
}

// 왼쪽으로 밀면 고정·삭제가 나온다 (사용자 요청). 카드를 통째로 밀면 짧은 제목이 가려져서 글은 두고 버튼만 들어온다.
// 세로로 움직이면 목록 스크롤에 맡긴다(CSS touch-action).
const SWIPE_W = 144; // App.css .memo-swipe-acts 너비와 같다
function SwipeCard({ memo, current, swiped, onSwipe, onOpen, onPin, onDelete }) {
  const [drag, setDrag] = useState(null); // 끄는 중인 만큼(px, 왼쪽이 음수)
  const start = useRef(null);
  const dragged = useRef(false); // 끌고 난 뒤 따라오는 click 으로 메모가 열리지 않게
  const shift = swiped ? -SWIPE_W : 0;
  const { title, rest } = cardText(memo.lines);

  const down = (e) => {
    dragged.current = false;
    start.current = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  };
  const move = (e) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    if (!dragged.current) {
      const dy = Math.abs(e.clientY - start.current.y);
      if (Math.max(Math.abs(dx), dy) < 8) return;
      if (dy >= Math.abs(dx)) { start.current = null; return; }
      dragged.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setDrag(Math.min(0, Math.max(-SWIPE_W, shift + dx)));
  };
  const end = (e) => {
    if (start.current && dragged.current && e.type === 'pointerup') {
      const dx = e.clientX - start.current.x;
      if (Math.abs(dx) > 40) onSwipe(dx < 0);
    }
    start.current = null;
    setDrag(null);
  };
  const act = run => () => { onSwipe(false); run(); };
  const x = drag ?? shift;
  const transition = drag != null ? 'none' : undefined;
  return (
    <div className={`memo-swipe ${swiped ? 'memo-swipe--open' : ''}`}>
      <div className="memo-swipe-acts" inert={!swiped} style={{ transform: `translateX(${SWIPE_W + x}px)`, transition }}>
        <button onClick={act(() => onPin(memo))}><Icon name="pin" />{memo.pinned ? '고정 해제' : '고정'}</button>
        <button className="memo-swipe-del" onClick={act(() => onDelete(memo.id))}><Icon name="trash" />삭제</button>
      </div>
      <button className={`memo-card ${current ? 'memo-card--open' : ''}`}
        style={{ paddingRight: 14 - x, transition }}
        onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
        onClick={() => {
          if (dragged.current) { dragged.current = false; return; }
          if (swiped) onSwipe(false); else onOpen(memo.id);
        }}>
        <strong>{title}</strong>
        <span><b className="memo-tag">{MEMO_CATS[memo.category]}</b> {rest.join(', ')}</span>
      </button>
    </div>
  );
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
