import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { EditorState, Plugin, TextSelection } from 'prosemirror-state';
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { history, undo, redo } from 'prosemirror-history';
import { baseKeymap, splitBlock, toggleMark } from 'prosemirror-commands';
import { Fragment, Slice } from 'prosemirror-model';
import { memoSchema, linesToDoc, docToLines, textToSlice, sameButFolds, rows, subtreeEnd } from '../utils/memoDoc';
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
const CALENDAR_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/></svg>';

const FOLD_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.6.8l8.6-6.5a1 1 0 0 0 0-1.6L9.6 4.7A1 1 0 0 0 8 5.5z"/></svg>';

const newId = () => crypto.randomUUID();
const el = (tag, className) => Object.assign(document.createElement(tag), { className });

// 줄 하나: [접기] [체크] 글 [열기] [날짜]. 체크·링크·날짜는 글이 아니라서 편집 대상에서 뺀다.
class LineView {
  constructor(node, view, getPos, ctx) {
    Object.assign(this, { node, view, getPos, ctx });
    this.dom = el('div', 'memo-line');
    this.contentDOM = el('div', 'memo-line-text');
    this.fold = el('button', 'memo-fold');
    this.fold.type = 'button';
    this.fold.innerHTML = FOLD_SVG;
    this.check = el('button', 'memo-check');
    this.check.type = 'button';
    this.tail = el('span', 'memo-line-tail');
    this.link = Object.assign(el('a', 'memo-link'), { target: '_blank', rel: 'noopener noreferrer', textContent: '열기' });
    this.date = el('button', 'memo-date');
    this.date.type = 'button';
    this.fold.contentEditable = this.check.contentEditable = this.tail.contentEditable = 'false';
    this.tail.append(this.link, this.date);
    this.dom.append(this.fold, this.check, this.contentDOM, this.tail);
    // 누를 때 커서(휴대폰 자판)가 사라지지 않게
    this.fold.addEventListener('mousedown', e => e.preventDefault());
    this.fold.addEventListener('click', () => ctx.fold(this.node.attrs.id));
    this.check.addEventListener('mousedown', e => e.preventDefault());
    this.check.addEventListener('click', () => ctx.toggle(this.node.attrs.id));
    this.date.addEventListener('mousedown', e => e.preventDefault());
    this.date.addEventListener('click', () => ctx.pickDate(this.node.attrs.id));
    ctx.lineViews.add(this);
    this.refresh();
  }

  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.refresh();
    return true;
  }

  refresh() {
    const { id, c, g, d } = this.node.attrs;
    const { live, today, linking } = this.ctx.info();
    const item = live.get(id);
    const linked = item?.itemId != null;
    const checked = linked ? item.c : c;
    const text = this.node.textContent;
    this.dom.classList.toggle('memo-line--done', !!checked);
    this.dom.classList.toggle('memo-line--empty', !text);
    this.dom.classList.toggle('memo-line--toggle', g !== null);
    this.dom.style.paddingLeft = d ? `${d * 32}px` : '';
    this.fold.hidden = g === null;
    this.fold.setAttribute('aria-expanded', String(!!g));
    this.fold.setAttribute('aria-label', `${text || '토글'} ${g ? '접기' : '펼치기'}`);
    this.check.hidden = checked === null;
    this.check.classList.toggle('memo-check--on', !!checked);
    this.check.setAttribute('aria-pressed', String(!!checked));
    this.check.setAttribute('aria-label', `${text || '빈 줄'} 완료`);
    const url = text.match(/https?:\/\/[^\s]+/)?.[0];
    this.link.hidden = !url;
    if (url) this.link.href = url;
    // 체크 줄에만 — 책 요약 같은 글에 줄마다 달력 아이콘이 붙어 지저분했다 (사용자 지적)
    this.date.hidden = checked === null || !text.trim();
    this.date.disabled = linking.has(id);
    const label = linked && item.date ? shortDate(item.date, today) : '';
    if (this.dateLabel !== label) {
      this.dateLabel = label;
      if (label) this.date.textContent = label; else this.date.innerHTML = CALENDAR_SVG;
      this.date.classList.toggle('memo-date--set', !!label);
    }
    this.date.setAttribute('aria-label', label ? `날짜 ${label}, 바꾸기` : '날짜를 정해 달력에 넣기');
    this.date.title = '날짜를 정해 달력에 넣기';
  }

  stopEvent(e) { return this.fold.contains(e.target) || this.check.contains(e.target) || this.tail.contains(e.target); }
  // 우리가 그린 체크·날짜와 class 변화만 무시한다. 휴대폰은 브라우저가 Enter 로 줄을 먼저 쪼개고
  // 편집기가 그 변화를 읽어 처리하므로, 줄 안에 새 칸이 생긴 것까지 무시하면 Enter 가 먹지 않는다.
  ignoreMutation(m) {
    if (m.type === 'selection') return false;
    return this.fold.contains(m.target) || this.check.contains(m.target) || this.tail.contains(m.target) || (m.target === this.dom && m.type === 'attributes');
  }
  // 브라우저가 쪼개며 남긴 칸 치우기 (내용은 편집기가 다시 그린다)
  tidy() {
    const own = [this.fold, this.check, this.contentDOM, this.tail];
    if (this.dom.childNodes.length !== own.length || own.some((n, i) => this.dom.childNodes[i] !== n)) this.dom.replaceChildren(...own);
  }
  destroy() { this.ctx.lineViews.delete(this); }
}

// 줄 id 가 없거나 겹치면(줄 나누기·복사) 새로 붙인다. 겹치면 위쪽 줄이 원래 id 를 갖는다.
const uniqueIds = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some(t => t.docChanged)) return null;
    const seen = new Set();
    let tr = null;
    state.doc.forEach((node, pos) => {
      if (node.attrs.id && !seen.has(node.attrs.id)) { seen.add(node.attrs.id); return; }
      const id = newId();
      seen.add(id);
      tr = (tr ?? state.tr).setNodeAttribute(pos, 'id', id);
    });
    return tr;
  },
});

// 줄 맨 앞에 [] 를 치면 바로 체크박스, > 를 치고 띄어쓰면 토글. 한글 자판·휴대폰은 글자가 묶여 들어와서 키가 아니라 결과를 보고 바꾼다.
const shortcuts = new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some(t => t.docChanged) || trs.some(t => t.getMeta('history$') || t.getMeta('fromOutside'))) return null;
    const { $from } = state.selection;
    if ($from.index(0) === 0) return null;
    const { attrs, textContent } = $from.parent;
    // [] 는 닫는 순간 바뀐다. 습관처럼 이어 친 띄어쓰기는 체크박스 줄 맨 앞에 남기지 않는다
    if (attrs.c !== null && $from.parentOffset === 1 && /^[ \u00a0]/.test(textContent)) {
      return state.tr.delete($from.start(), $from.start() + 1);
    }
    const mark = textContent.match(/^(>[ \u00a0]|\[ ?\][ \u00a0]?)/)?.[0];
    if (!mark || $from.parentOffset < mark.trimEnd().length) return null;
    const next = mark[0] === '>' ? { ...attrs, c: null, g: attrs.g ?? true } : { ...attrs, c: attrs.c ?? false, g: null };
    return state.tr.delete($from.start(), $from.start() + mark.length).setNodeMarkup($from.before(), null, next);
  },
});

// 토글 구조 지키기: 윗줄보다 두 단계 이상 깊어질 수 없고(제목이 지워지면 내용은 밖으로 나온다),
// 커서가 접힌 곳에 들어가면 펼친다. 접힌 줄은 여기서 숨긴다.
const outline = new Plugin({
  appendTransaction(trs, _old, state) {
    let tr = null;
    if (trs.some(t => t.docChanged)) {
      let max = 0;
      state.doc.forEach((node, pos, index) => {
        const g = index === 0 || node.attrs.c !== null ? null : node.attrs.g;
        const d = Math.max(0, Math.min(node.attrs.d, max));
        if (g !== node.attrs.g || d !== node.attrs.d) tr = (tr ?? state.tr).setNodeMarkup(pos, null, { ...node.attrs, g, d });
        max = g === null ? d : d + 1;
      });
    }
    const doc = tr?.doc ?? state.doc;
    const { $head, empty } = state.selection;
    const at = $head.index(0);
    if (empty && rows(doc)[at]?.hidden) {
      let { d } = doc.child(at).attrs;
      for (let i = at - 1; i >= 0 && d > 0; i--) {
        const line = doc.child(i);
        if (line.attrs.d >= d) continue;
        d = line.attrs.d;
        if (line.attrs.g === false) tr = (tr ?? state.tr).setNodeAttribute(doc.resolve(0).posAtIndex(i), 'g', true);
      }
    }
    return tr;
  },
  props: {
    decorations: state => DecorationSet.create(state.doc, rows(state.doc).filter(r => r.hidden)
      .map(r => Decoration.node(r.pos, r.pos + r.node.nodeSize, { class: 'memo-line--hidden' }))),
  },
});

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
    const line = memoSchema.nodes.line;
    const enter = (state, dispatch, view) => {
      const { $from, empty } = state.selection;
      const node = $from.parent;
      const index = $from.index(0);
      if (empty && index > 0 && node.attrs.c !== null && !node.content.size && !isLinked(node.attrs.id)) {
        dispatch(state.tr.setNodeAttribute($from.before(), 'c', null)); // 빈 체크 줄에서 Enter = 체크리스트 끝내기
        return true;
      }
      const { g, d } = node.attrs;
      const last = index + 1 >= state.doc.childCount || state.doc.child(index + 1).attrs.d < d;
      if (empty && !node.content.size && (g !== null || (d > 0 && last))) {
        // 빈 토글에서 Enter = 일반 글로, 토글 안 마지막 빈 줄에서 Enter = 토글 밖으로
        dispatch(state.tr.setNodeMarkup($from.before(), null, { ...node.attrs, ...(g !== null ? { g: null } : { d: d - 1 }) }));
        return true;
      }
      if (empty && g === false && $from.parentOffset > 0) {
        // 접힌 토글에서 Enter = 숨은 내용 아래에 새 토글. 커서 뒤의 글은 가져간다
        const rest = node.content.cut($from.parentOffset);
        const at = $from.posAtIndex(subtreeEnd(state.doc, index), 0);
        const tr = state.tr.insert(at, line.create({ id: newId(), g: false, d }, rest)).delete($from.pos, $from.end());
        dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(at, -1) + 1)).scrollIntoView());
        return true;
      }
      if (empty && $from.parentOffset === 0 && node.content.size) {
        // 줄 맨 앞 Enter 는 위에 빈 줄 — 글이 새 줄로 옮겨 가면 할일 연결이 끊긴다
        const c = index > 0 && node.attrs.c !== null ? false : null;
        dispatch(state.tr.insert($from.before(), line.create({ id: newId(), c, d })).scrollIntoView());
        return true;
      }
      return splitBlock(state, dispatch && ((tr) => {
        const $at = tr.selection.$from;
        const c = index > 0 && node.attrs.c !== null ? false : null;
        dispatch(tr.setNodeMarkup($at.before(), null, { id: newId(), c, g: null, d: g === null ? d : d + 1 }));
      }), view);
    };
    const backspace = (state, dispatch) => {
      const { $from, empty } = state.selection;
      if (!empty || $from.parentOffset !== 0) return false;
      const { id, c, g, d } = $from.parent.attrs;
      if (g !== null) { dispatch(state.tr.setNodeAttribute($from.before(), 'g', null)); return true; }
      if (c !== null && !isLinked(id)) { dispatch(state.tr.setNodeAttribute($from.before(), 'c', null)); return true; }
      const next = $from.index(0) + 1;
      if (d > 0 && (next >= state.doc.childCount || state.doc.child(next).attrs.d < d)) {
        dispatch(state.tr.setNodeAttribute($from.before(), 'd', d - 1));
        return true;
      }
      return false;
    };
    // Tab = 위 토글 안으로, Shift-Tab = 밖으로. 토글을 옮기면 내용도 따라간다
    const indent = by => (state, dispatch) => {
      const { $from, $to } = state.selection;
      const from = $from.index(0);
      const to = Math.max($to.index(0) + 1, subtreeEnd(state.doc, $to.index(0)));
      if (from === 0) return false;
      const above = state.doc.child(from - 1).attrs;
      const { d } = $from.parent.attrs;
      if (by > 0 ? d >= (above.g === null ? above.d : above.d + 1) : d === 0) return false;
      const tr = state.tr;
      for (const { node, pos, index } of rows(state.doc)) {
        if (index >= from && index < to) tr.setNodeAttribute(pos, 'd', Math.max(0, node.attrs.d + by));
        if (by > 0 && index === from - 1 && node.attrs.g === false) tr.setNodeAttribute(pos, 'g', true);
      }
      dispatch(tr);
      return true;
    };
    const mark = type => toggleMark(type);
    const ctx = {
      lineViews: lineViews.current,
      info: () => latest.current,
      toggle: (id) => {
        const itemId = latest.current.live.get(id)?.itemId;
        if (itemId != null) { latest.current.onToggleItem(itemId); return; }
        const { state } = view;
        state.doc.forEach((node, pos) => {
          if (node.attrs.id === id) view.dispatch(state.tr.setNodeAttribute(pos, 'c', !node.attrs.c));
        });
        flush();
      },
      fold: (id) => {
        const { state } = view;
        const row = rows(state.doc).find(r => r.node.attrs.id === id);
        if (!row) return;
        const open = !row.node.attrs.g;
        const tr = state.tr.setNodeAttribute(row.pos, 'g', open).setMeta('addToHistory', false);
        const end = subtreeEnd(state.doc, row.index);
        const { $from, $to } = state.selection;
        // 접는 내용 안에 커서가 있으면 제목 끝으로 옮긴다
        if (!open && [$from, $to].some($p => $p.index(0) > row.index && $p.index(0) < end)) {
          tr.setSelection(TextSelection.create(tr.doc, row.pos + row.node.nodeSize - 1));
        }
        view.dispatch(tr);
      },
      pickDate: (id) => { flush(); latest.current.onPickLineDate(id); },
    };
    const view = new EditorView(host.current, {
      state: EditorState.create({
        doc: linesToDoc(latest.current.memo.lines),
        plugins: [
          keymap({
            Enter: enter, 'Shift-Enter': enter, Backspace: backspace, Tab: indent(1), 'Shift-Tab': indent(-1),
            'Mod-b': mark(M.bold), 'Mod-i': mark(M.italic), 'Mod-u': mark(M.underline), 'Mod-Shift-x': mark(M.strike),
            'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo,
            'Mod-Enter': (state) => {
              const { id, c } = state.selection.$from.parent.attrs;
              if (c !== null) ctx.toggle(id);
              return true;
            },
          }),
          keymap(baseKeymap), history(), uniqueIds, shortcuts, outline,
        ],
      }),
      attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': '메모 내용', class: 'memo-doc' },
      nodeViews: { line: (node, v, getPos) => new LineView(node, v, getPos, ctx) },
      clipboardTextParser: t => textToSlice(t),
      clipboardTextSerializer: slice => slice.content.textBetween(0, slice.content.size, '\n'),
      // 토글 안에 붙여넣으면 여러 줄도 그 안에 들어가게
      transformPasted: (slice, v) => {
        const { d, g } = v.state.selection.$from.parent.attrs;
        const base = g === null ? d : d + 1;
        const nodes = [];
        slice.content.forEach(n => nodes.push(n));
        if (!base || nodes.some(n => n.type !== line)) return slice;
        const least = Math.min(...nodes.map(n => n.attrs.d));
        return new Slice(Fragment.from(nodes.map(n => line.create({ ...n.attrs, d: n.attrs.d - least + base }, n.content))), slice.openStart, slice.openEnd);
      },
      transformPastedHTML: html => html.replace(/<br\s*\/?>/gi, '</p><p>'),
      handleDOMEvents: {
        focus: () => { setFocused(true); return false; },
        blur: () => { flush(); setFocused(false); latest.current.onLeave(); return false; },
      },
      dispatchTransaction(tr) {
        view.updateState(view.state.apply(tr));
        lineViews.current.forEach(v => v.tidy());
        const { state } = view;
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
