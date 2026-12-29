import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { TextSelection } from 'prosemirror-state';
import { toggleMark } from 'prosemirror-commands';
import { memoSchema, linesToDoc, docToLines, sameButFolds, rows, subtreeEnd } from '../utils/memoDoc';
import { createMemoView, newId } from '../utils/memoEditing';
import { MEMO_CATS, classifyMemo, isSettled, shortDate } from '../utils/memoRules';
import { IconBtn } from './MemoIcons';

// 메모 편집기. 처음엔 줄마다 입력칸이 따로였는데, 여러 줄 선택·중간 수정이 불편하고 서식도 못 써서
// 메모 전체를 하나로 이어 쓰는 편집기(ProseMirror)로 바꿨다 (사용자 요청).
// 완료·날짜는 문서가 아니라 연결된 할일(memo prop)이 기준이라, 줄 양옆의 체크·날짜는 LineView 가 따로 그린다.

const SAVE_DELAY = 600;
const M = memoSchema.marks;
const FORMATS = [
  ['bold', 'B', '굵게 (⌘B)'], ['italic', 'I', '기울임 (⌘I)'],
  ['underline', 'U', '밑줄 (⌘U)'], ['strike', 'S', '취소선 (⌘⇧X)'],
];

export default function MemoEditor({
  memo, today, linking, learned, onBack, onSave, onLeave, onRenameItem, onToggleItem, onCategory, onDelete,
  onPickLineDate, onPickReview, say,
}) {
  const host = useRef(null);
  const viewRef = useRef(null);
  const dirty = useRef(false);
  const timer = useRef(null);
  const links = useRef(new Map()); // 줄 id → 할일 id. 지웠다가 ⌘Z 로 되살린 줄도 연결을 잃지 않게 계속 갖고 있는다
  const lineViews = useRef(new Set());
  const [focused, setFocused] = useState(false);
  const [text, setText] = useState(() => memo.lines.map(l => l.t).join('\n'));
  const [active, setActive] = useState(() => new Set());

  const live = new Map(memo.lines.map(l => [l.id, l]));
  for (const l of memo.lines) {
    if (l.itemId != null) links.current.set(l.id, l.itemId);
    else links.current.delete(l.id); // 분류를 바꿔 할일에서 뺀 줄
  }
  const latest = useRef(null);
  latest.current = { memo, live, today, linking, onSave, onLeave, onRenameItem, onToggleItem, onPickLineDate, say };

  const isLinked = id => latest.current.live.get(id)?.itemId != null;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (!dirty.current || !viewRef.current) return;
    dirty.current = false;
    const now = latest.current;
    const next = docToLines(viewRef.current.state.doc);
    const foldsOnly = sameButFolds(next, now.memo.lines);
    now.onSave(now.memo.id, m => ({
      ...(foldsOnly ? { updatedAt: m.updatedAt } : {}),
      lines: next.map(l => ({ ...l, itemId: links.current.get(l.id) ?? m.lines.find(x => x.id === l.id)?.itemId ?? null })),
    }));
    for (const l of next) {
      const before = now.live.get(l.id);
      const title = l.t.trim();
      if (before?.itemId != null && title && title !== before.t.trim()) now.onRenameItem(before.itemId, title);
    }
    const kept = new Set(next.map(l => l.id));
    if (now.memo.lines.some(l => l.itemId != null && !kept.has(l.id))) now.say('줄을 지웠습니다. 만들어 둔 할일은 남아 있습니다');
  }, []);

  // 편집기는 메모를 열 때 한 번 만든다 (메모가 바뀌면 key 로 새로 마운트된다)
  useLayoutEffect(() => {
    const view = createMemoView(host.current, {
      lines: latest.current.memo.lines, first: 1, label: '메모 내용',
      info: () => latest.current, lineViews: lineViews.current, isLinked,
      onCheck: (id) => {
        const itemId = latest.current.live.get(id)?.itemId;
        if (itemId != null) latest.current.onToggleItem(itemId);
        return itemId != null;
      },
      pickDate: (id) => { flush(); latest.current.onPickLineDate(id); },
      handleDOMEvents: {
        focus: () => { setFocused(true); return false; },
        blur: () => { flush(); setFocused(false); latest.current.onLeave(); return false; },
      },
      onChange: (state, tr) => {
        const { $from, from, to, empty } = state.selection;
        const on = new Set(Object.keys(M).filter(k => empty
          ? !!M[k].isInSet(state.storedMarks ?? $from.marks())
          : state.doc.rangeHasMark(from, to, M[k])));
        if ($from.parent.attrs.c !== null) on.add('check');
        if ($from.parent.attrs.g !== null) on.add('toggle');
        setActive(on);
        if (!tr.docChanged || tr.getMeta('fromOutside')) return;
        setText(state.doc.textBetween(0, state.doc.content.size, '\n'));
        dirty.current = true;
        clearTimeout(timer.current);
        timer.current = setTimeout(flush, SAVE_DELAY);
      },
    });
    viewRef.current = view;
    // 화면을 떠나거나 앱이 뒤로 가면 기다리지 않고 저장
    const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      const changed = dirty.current;
      flush();
      if (changed) latest.current.onLeave();
      viewRef.current = null;
      view.destroy();
    };
  }, [flush]);

  // 연결된 할일의 완료·날짜가 바뀌면 줄 양옆만 다시 그린다
  useEffect(() => { lineViews.current.forEach(v => v.refresh()); }, [memo.lines, today, linking]);

  // 다른 기기·달력에서 바뀐 글은 적고 있지 않을 때만 받아들인다
  useEffect(() => {
    const view = viewRef.current;
    if (!view || dirty.current) return;
    const doc = linesToDoc(memo.lines);
    const now = view.state.doc;
    if (doc.eq(now)) return;
    if (focused) {
      // 적는 중이라도 글이 그대로면 체크 여부만 맞춘다 (사파리는 분류 버튼을 눌러도 커서가 글에 남는다)
      const same = doc.childCount === now.childCount
        && rows(doc).every(({ node, index }) => node.attrs.id === now.child(index).attrs.id && node.content.eq(now.child(index).content));
      if (!same) return;
      const tr = view.state.tr.setMeta('fromOutside', true).setMeta('addToHistory', false);
      rows(now).forEach(({ pos, index }) => tr.setNodeAttribute(pos, 'c', doc.child(index).attrs.c));
      view.dispatch(tr);
      return;
    }
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content)
      .setMeta('fromOutside', true).setMeta('addToHistory', false));
    setText(memo.lines.map(l => l.t).join('\n'));
  }, [memo.lines, focused]);

  const run = (command) => {
    const view = viewRef.current;
    command(view.state, view.dispatch, view);
    view.focus();
  };

  // 고른 줄들을 체크박스로 / 다시 글로. 제목만 골라져 있으면 맨 아래에 체크 줄을 새로 만든다.
  const pickedRows = state => rows(state.doc).filter(r =>
    r.index > 0 && r.pos < state.selection.to && r.pos + r.node.nodeSize > state.selection.from);

  // 고른 첫 줄을 토글 제목으로, 나머지 줄은 그 안으로. 토글 하나를 고르면 푼다.
  const toggleToggle = (state, dispatch) => {
    const picked = pickedRows(state);
    if (!picked.length) {
      const end = state.doc.content.size;
      const tr = state.tr.insert(end, memoSchema.nodes.line.create({ id: newId(), g: true }));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
      return;
    }
    const [head, ...rest] = picked;
    if (head.node.attrs.g !== null) { dispatch(state.tr.setNodeAttribute(head.pos, 'g', null)); return; }
    if (isLinked(head.node.attrs.id)) { say('할일로 만든 줄은 토글 제목으로 쓸 수 없습니다'); return; }
    const tr = state.tr.setNodeMarkup(head.pos, null, { ...head.node.attrs, c: null, g: true });
    const end = rest.length ? subtreeEnd(state.doc, rest.at(-1).index) : 0;
    for (const { node, pos, index } of rows(state.doc)) {
      if (index > head.index && index < end) tr.setNodeAttribute(pos, 'd', Math.max(node.attrs.d, head.node.attrs.d) + 1);
    }
    dispatch(tr);
  };

  const toggleChecklist = (state, dispatch) => {
    let picked = pickedRows(state);
    if (picked.length > 1) picked = picked.filter(p => p.node.attrs.g === null); // 토글 제목은 그대로
    if (!picked.length) {
      const end = state.doc.content.size;
      const tr = state.tr.insert(end, memoSchema.nodes.line.create({ id: newId(), c: false }));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView());
      return;
    }
    const off = picked.every(p => p.node.attrs.c !== null);
    const free = picked.filter(p => !isLinked(p.node.attrs.id));
    if (off && !free.length) { say('할일로 만든 줄은 항상 체크박스입니다'); return; }
    const tr = state.tr;
    for (const { node, pos } of free) {
      if (off || node.attrs.c === null) tr.setNodeMarkup(pos, null, { ...node.attrs, c: off ? null : false, g: null });
    }
    dispatch(tr);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      say('메모를 복사했습니다');
    } catch { say('복사하지 못했습니다'); }
  };

  const settled = isSettled(memo);
  const rec = memo.category === 'none' ? classifyMemo(text, learned) : null;
  const keepFocus = e => e.preventDefault();
  return (
    <div className="memo-editor">
      <div className="memo-bar">
        <button className="memo-back" onClick={onBack}>‹ 메모</button>
        <span className="memo-bar-gap" />
        <IconBtn name="copy" label="전체 복사" onClick={copy} />
        <IconBtn name="pin" label={memo.pinned ? '고정 해제' : '상단 고정'} active={memo.pinned}
          onClick={() => { flush(); onSave(memo.id, { pinned: !memo.pinned }); }} />
        <IconBtn name="trash" label="메모 삭제" onClick={() => { flush(); onDelete(); }} />
      </div>
      <div className="memo-meta">
        <div className="memo-chips" role="group" aria-label="분류">
          {Object.entries(MEMO_CATS).map(([k, label]) => (
            <button key={k} className="memo-chip" aria-pressed={memo.category === k}
              onClick={() => { flush(); onCategory(k); }}>{label}</button>
          ))}
        </div>
        {rec && rec.category !== 'none' && (
          <button className="memo-chip memo-chip--rec memo-suggest" onClick={() => { flush(); onCategory(rec.category); }}>
            <span>추천</span> {MEMO_CATS[rec.category]}{rec.why && <span> (‘{rec.why}’)</span>}
          </button>
        )}
        {settled ? <p>끝냈거나 날짜를 정한 할일이라 다시 묻지 않습니다.</p> : (
          <button className="memo-review-date" onClick={onPickReview}>
            {memo.reviewOn ? `다시 볼 날: ${shortDate(memo.reviewOn < today ? today : memo.reviewOn, today)}` : '다시 볼 날 정하기'}
          </button>
        )}
      </div>
      <div className="memo-format" role="toolbar" aria-label="서식" onMouseDown={keepFocus}>
        {FORMATS.map(([k, letter, label]) => (
          <IconBtn key={k} label={label} active={active.has(k)} aria-pressed={active.has(k)} onClick={() => run(toggleMark(M[k]))}>
            <span className={`memo-format-${k}`}>{letter}</span>
          </IconBtn>
        ))}
        <IconBtn name="check" label="체크박스 (줄 앞에 [] 입력)" active={active.has('check')} aria-pressed={active.has('check')}
          onClick={() => run(toggleChecklist)} />
        <IconBtn name="toggle" label="토글: 고른 줄을 묶어 접기 (줄 앞에 > 입력)" active={active.has('toggle')} aria-pressed={active.has('toggle')}
          onClick={() => run(toggleToggle)} />
      </div>
      <div className="memo-lines" ref={host} />
    </div>
  );
}
