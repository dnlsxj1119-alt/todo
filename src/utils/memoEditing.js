import { EditorState, Plugin, TextSelection } from 'prosemirror-state';
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { history, undo, redo } from 'prosemirror-history';
import { baseKeymap, splitBlock, toggleMark } from 'prosemirror-commands';
import { Fragment, Slice } from 'prosemirror-model';
import { memoSchema, linesToDoc, textToSlice, rows, subtreeEnd } from './memoDoc';
import { shortDate } from './memoRules';

// 메모 글칸(ProseMirror)의 공통 부분. 메모 편집기와 위쪽 '생각나는 대로 적기' 칸이 같이 쓴다.
// 빠른 입력칸은 처음엔 보통 글상자라 > 토글과 [] 체크박스가 안 됐다 (사용자 지적).
// first: 토글·체크박스가 될 수 있는 첫 줄 번호. 메모 편집기는 맨 윗줄이 제목이라 1, 빠른 입력칸은 0.

const M = memoSchema.marks;
const line = memoSchema.nodes.line;
const CALENDAR_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/></svg>';

const FOLD_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.6.8l8.6-6.5a1 1 0 0 0 0-1.6L9.6 4.7A1 1 0 0 0 8 5.5z"/></svg>';

export const newId = () => crypto.randomUUID();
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
    // 누르면 접고 펴기, 누른 채 끌면 내용째 옮기기 (노션처럼, 사용자 요청)
    this.fold.title = '누르면 접기·펼치기, 끌면 옮기기';
    this.fold.addEventListener('pointerdown', e => dragToggle(e, view, this, ctx.first));
    this.fold.addEventListener('click', () => { if (!this.dragged) ctx.fold(this.node.attrs.id); this.dragged = false; });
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
    this.date.hidden = !this.ctx.pickDate || checked === null || !text.trim();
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
const shortcuts = first => new Plugin({
  appendTransaction(trs, _old, state) {
    if (!trs.some(t => t.docChanged) || trs.some(t => t.getMeta('history$') || t.getMeta('fromOutside'))) return null;
    const { $from } = state.selection;
    if ($from.index(0) < first) return null;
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
const outline = first => new Plugin({
  appendTransaction(trs, _old, state) {
    let tr = null;
    if (trs.some(t => t.docChanged)) {
      let max = 0;
      state.doc.forEach((node, pos, index) => {
        const g = index < first || node.attrs.c !== null ? null : node.attrs.g;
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

const INDENT = 32; // 깊이 한 단계 (LineView 의 paddingLeft 와 같다)
const posOf = (doc, index) => doc.resolve(0).posAtIndex(index);

// 끌고 있는 자리에 놓으면 어디로 갈지: { at: 줄 번호, d: 깊이, y, left }
function dropTarget(view, id, x, y, startX, first) {
  const all = rows(view.state.doc);
  const head = all.find(r => r.node.attrs.id === id);
  if (!head) return null;
  const end = subtreeEnd(view.state.doc, head.index);
  const others = all.filter(r => !r.hidden && (r.index < head.index || r.index >= end));
  const box = r => view.nodeDOM(r.pos).getBoundingClientRect();
  let k = others.findIndex((r) => { const b = box(r); return y < (b.top + b.bottom) / 2; });
  if (k < 0) k = others.length;
  k = Math.max(k, first);
  const prev = others[k - 1];
  const next = others[k];
  if (!prev && !next) return null;
  // 접힌 토글 뒤에 놓으면 숨은 내용 다음. 아랫줄보다 얕으면 그 줄들이 딸려 들어오므로 그만큼은 깊게 둔다
  const at = !prev ? next.index : prev.node.attrs.g === false ? subtreeEnd(view.state.doc, prev.index) : prev.index + 1;
  const max = !prev ? 0 : prev.node.attrs.d + (prev.node.attrs.g ? 1 : 0);
  const min = next?.node.attrs.d ?? 0;
  const d = Math.max(min, Math.min(max, head.node.attrs.d + Math.round((x - startX) / INDENT)));
  return { head, end, at, d, y: prev ? box(prev).bottom : box(next).top, box: box(prev ?? next) };
}

function moveBlock(view, { head, end, at, d }) {
  const { doc } = view.state;
  const by = d - head.node.attrs.d;
  if (at >= head.index && at <= end && !by) return;
  const [from, to, target] = [head.pos, posOf(doc, end), posOf(doc, at)];
  const nodes = [];
  for (let i = head.index; i < end; i++) {
    const node = doc.child(i);
    nodes.push(line.create({ ...node.attrs, d: node.attrs.d + by }, node.content));
  }
  const tr = view.state.tr.insert(target, nodes);
  tr.delete(tr.mapping.map(from, 1), tr.mapping.map(to, -1));
  const start = target >= to ? target - (to - from) : target;
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + head.node.nodeSize - 1)));
}

function dragToggle(e, view, lineView, first) {
  lineView.dragged = false;
  if (!e.isPrimary || e.button !== 0) return;
  const handle = lineView.fold;
  const { clientX: startX, clientY: startY, pointerId } = e;
  let [x, y] = [startX, startY];
  let mark = null;   // 놓일 자리를 보여 주는 가로줄
  let faded = [];
  let timer = null;
  const scroller = view.dom.parentElement;
  const target = () => dropTarget(view, lineView.node.attrs.id, x, y, startX, first);
  const show = () => {
    const t = target();
    mark.hidden = !t;
    if (!t) return;
    const left = t.box.left + t.d * INDENT;
    Object.assign(mark.style, { left: `${left}px`, top: `${t.y - 1}px`, width: `${Math.max(40, t.box.right - left)}px` });
  };
  const begin = () => {
    lineView.dragged = true;
    mark = document.body.appendChild(el('div', 'memo-drop-mark'));
    const { doc } = view.state;
    const { index } = rows(doc).find(r => r.node.attrs.id === lineView.node.attrs.id);
    for (let i = index; i < subtreeEnd(doc, index); i++) faded.push(view.nodeDOM(posOf(doc, i)));
    faded.forEach(n => n.classList.add('memo-line--dragging'));
    // 위아래 끝에 대고 있으면 글칸이 따라 움직인다
    timer = setInterval(() => {
      const b = scroller.getBoundingClientRect();
      const by = y < b.top + 32 ? -8 : y > b.bottom - 32 ? 8 : 0;
      if (by) { scroller.scrollTop += by; show(); }
    }, 16);
  };
  const move = (ev) => {
    if (ev.pointerId !== pointerId) return;
    [x, y] = [ev.clientX, ev.clientY];
    if (!mark && Math.hypot(x - startX, y - startY) < 6) return;
    if (!mark) begin();
    show();
  };
  const finish = (ev) => {
    if (ev.type === 'keydown' ? ev.key !== 'Escape' : ev.pointerId !== pointerId) return;
    const t = mark && ev.type === 'pointerup' ? target() : null;
    clearInterval(timer);
    mark?.remove();
    faded.forEach(n => n.classList.remove('memo-line--dragging'));
    handle.removeEventListener('pointermove', move);
    ['pointerup', 'pointercancel'].forEach(k => handle.removeEventListener(k, finish));
    window.removeEventListener('keydown', finish, true);
    if (t) moveBlock(view, t);
  };
  handle.setPointerCapture(pointerId);
  handle.addEventListener('pointermove', move);
  ['pointerup', 'pointercancel'].forEach(k => handle.addEventListener(k, finish));
  window.addEventListener('keydown', finish, true);
}

// 토글 제목을 통째로 골라 복사·잘라내면 접혀서 안 보이는 내용도 같이 간다 (사용자 요청).
// 제목 글자 일부만 골랐거나 토글이 없으면 null — 보통 글처럼 복사한다.
function copiedBlocks({ doc, selection }) {
  const { $from, $to, empty } = selection;
  if (empty) return null;
  let [from, last] = [$from.index(0), $to.index(0)];
  let [start, stop] = [$from.parentOffset, $to.parentOffset];
  // 윗줄 끝에서 시작했거나 아랫줄 맨 앞에서 끝났으면 그 줄은 고른 게 아니다 (안 빼면 잘라낼 때 두 줄이 붙는다)
  if (from < last && start && start === $from.parent.content.size) { from++; start = 0; }
  if (from < last && !stop && $to.parent.content.size) { last--; stop = doc.child(last).content.size; }
  const headWhole = start === 0;
  const tailWhole = stop === doc.child(last).content.size;
  let has = false;
  for (let i = from; i <= last; i++) {
    if (doc.child(i).attrs.g !== null && (i > from || headWhole) && (i < last || tailWhole)) has = true;
  }
  if (!has) return null;
  const end = doc.child(last).attrs.g === false && tailWhole ? subtreeEnd(doc, last) : last + 1;
  const nodes = [];
  for (let i = from; i < end; i++) {
    const node = doc.child(i);
    nodes.push(node.cut(i === from ? start : 0, i === last ? stop : undefined));
  }
  return {
    nodes, from, end, headWhole, tailWhole,
    fromPos: posOf(doc, from) + 1 + start, toPos: tailWhole ? posOf(doc, end) - 1 : posOf(doc, last) + 1 + stop,
  };
}

function copyBlocks(view, e, first) {
  const blocks = copiedBlocks(view.state);
  if (!blocks || !e.clipboardData) return false;
  const { dom, text } = view.serializeForClipboard(new Slice(Fragment.from(blocks.nodes), 0, 0));
  e.preventDefault();
  e.clipboardData.clearData();
  e.clipboardData.setData('text/html', dom.innerHTML);
  e.clipboardData.setData('text/plain', text);
  if (e.type !== 'cut') return true;
  const { state } = view;
  const { from, end, headWhole, tailWhole, fromPos, toPos } = blocks;
  const tr = state.tr;
  if (headWhole && tailWhole && from >= first && end - from < state.doc.childCount) {
    tr.delete(posOf(state.doc, from), posOf(state.doc, end));
  } else {
    // 제목 줄이나 줄 중간부터 골랐으면 그 줄은 남긴다
    tr.delete(fromPos, toPos);
    if (headWhole) tr.setNodeMarkup(fromPos - 1, null, { ...state.doc.child(from).attrs, c: null, g: null });
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

// 토글이 든 붙여넣기는 줄째로 넣는다. 글 사이에 끼워 넣으면 첫 줄이 토글 제목이라는 표시를 잃는다.
function pasteBlocks(view, slice, first, isLinked) {
  const nodes = [];
  slice.content.forEach(n => nodes.push(n));
  if (!nodes.some(n => n.type === line && n.attrs.g !== null)) return false;
  const tr = view.state.tr.deleteSelection();
  const { $from } = tr.selection;
  const { attrs, content } = $from.parent;
  const index = $from.index(0);
  const pos = $from.before();
  let at;
  const fits = index >= first || (nodes[0].attrs.c === null && nodes[0].attrs.g === null); // 제목 자리엔 보통 글만
  if (fits && !content.size && attrs.c === null && attrs.g === null && !isLinked(attrs.id)) {
    tr.replaceWith(pos, $from.after(), nodes); // 빈 줄이면 그 자리에
    at = index;
  } else {
    if (attrs.g === false) tr.setNodeAttribute(pos, 'g', true);
    tr.insert($from.after(), nodes);
    at = index + 1;
  }
  const seen = rows(tr.doc).filter(r => r.index >= at && r.index < at + nodes.length && !r.hidden).at(-1);
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, seen.pos + seen.node.nodeSize - 1))
    .scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
  return true;
}

function commands(first, isLinked) {
  const enter = (state, dispatch, view) => {
    const { $from, empty } = state.selection;
    const node = $from.parent;
    const index = $from.index(0);
    if (empty && index >= first && node.attrs.c !== null && !node.content.size && !isLinked(node.attrs.id)) {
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
      const c = index >= first && node.attrs.c !== null ? false : null;
      dispatch(state.tr.insert($from.before(), line.create({ id: newId(), c, d })).scrollIntoView());
      return true;
    }
    return splitBlock(state, dispatch && ((tr) => {
      const $at = tr.selection.$from;
      const c = index >= first && node.attrs.c !== null ? false : null;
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
  return { enter, backspace, indent };
}

// 글칸을 만든다. info() 는 줄 옆 표시에 쓸 { live, today, linking }, pickDate 가 없으면 날짜 버튼을 안 그린다.
export function createMemoView(host, {
  lines, first, label, info, lineViews = new Set(), isLinked = () => false, onCheck = () => false, pickDate,
  onModEnter, onChange, handleDOMEvents = {},
}) {
  const { enter, backspace, indent } = commands(first, isLinked);
  const mark = type => toggleMark(type);
  const ctx = {
    first, lineViews, info, pickDate,
    toggle: (id) => {
      if (onCheck(id)) return; // 할일과 연결된 줄은 할일 쪽에서 바꾼다
      const { state } = view;
      state.doc.forEach((node, pos) => {
        if (node.attrs.id === id) view.dispatch(state.tr.setNodeAttribute(pos, 'c', !node.attrs.c));
      });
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
  };
  const view = new EditorView(host, {
    state: EditorState.create({
      doc: linesToDoc(lines),
      plugins: [
        keymap({
          Enter: enter, 'Shift-Enter': enter, Backspace: backspace, Tab: indent(1), 'Shift-Tab': indent(-1),
          'Mod-b': mark(M.bold), 'Mod-i': mark(M.italic), 'Mod-u': mark(M.underline), 'Mod-Shift-x': mark(M.strike),
          'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo,
          'Mod-Enter': (state) => {
            if (onModEnter) { onModEnter(); return true; }
            const { id, c } = state.selection.$from.parent.attrs;
            if (c !== null) ctx.toggle(id);
            return true;
          },
        }),
        keymap(baseKeymap), history(), uniqueIds, shortcuts(first), outline(first),
      ],
    }),
    attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, class: 'memo-doc' },
    nodeViews: { line: (node, v, getPos) => new LineView(node, v, getPos, ctx) },
    clipboardTextParser: t => textToSlice(t),
    clipboardTextSerializer: slice => slice.content.textBetween(0, slice.content.size, '\n'),
    // 토글 안에 붙여넣으면 여러 줄도 그 안에 들어가게. 토글 안에서 복사한 것은 밖에선 바깥 깊이로
    transformPasted: (slice, v) => {
      const { d, g } = v.state.selection.$from.parent.attrs;
      const base = g === null ? d : d + 1;
      const nodes = [];
      slice.content.forEach(n => nodes.push(n));
      if (!nodes.length || nodes.some(n => n.type !== line)) return slice;
      const least = Math.min(...nodes.map(n => n.attrs.d));
      return new Slice(Fragment.from(nodes.map(n => line.create({ ...n.attrs, d: n.attrs.d - least + base }, n.content))), slice.openStart, slice.openEnd);
    },
    transformPastedHTML: html => html.replace(/<br\s*\/?>/gi, '</p><p>'),
    handlePaste: (v, _e, slice) => pasteBlocks(v, slice, first, isLinked),
    handleDOMEvents: {
      copy: (v, e) => copyBlocks(v, e, first),
      cut: (v, e) => copyBlocks(v, e, first),
      ...handleDOMEvents,
    },
    dispatchTransaction(tr) {
      view.updateState(view.state.apply(tr));
      lineViews.forEach(v => v.tidy());
      onChange(view.state, tr);
    },
  });
  return view;
}
