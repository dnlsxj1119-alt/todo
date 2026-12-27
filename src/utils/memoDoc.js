import { Schema, Fragment, Slice } from 'prosemirror-model';

// 메모 편집기(ProseMirror)의 문서 ↔ 저장 형식(lines) 변환.
// 저장은 그대로 줄 배열이다: { id, t: 글, c: 체크 상태, itemId, m?: 서식, g?: 토글, d?: 깊이 }.
// 토글: g 가 true(펼침)/false(접힘)인 줄이 제목이고, 바로 아래에서 깊이 d 가 더 큰 줄들이 그 내용이다.
// 서식 m 은 [[시작, 끝, 'biu']] — 글(t)에 기호를 섞지 않아야 분류·검색·할일 제목이 그대로 동작한다.

const flag = v => (v ? v === 'true' : null);

export const memoSchema = new Schema({
  nodes: {
    doc: { content: 'line+' },
    line: {
      content: 'text*',
      attrs: { id: { default: null }, c: { default: null }, g: { default: null }, d: { default: 0 } },
      parseDOM: [
        {
          tag: 'div[data-memo-line]',
          getAttrs: el => ({ id: el.dataset.memoLine || null, c: flag(el.dataset.c), g: flag(el.dataset.g), d: Number(el.dataset.d) || 0 }),
        },
        ...['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'tr', 'div'].map(tag => ({ tag })),
      ],
      toDOM: n => ['div', { 'data-memo-line': n.attrs.id ?? '', 
        ...(n.attrs.c === null ? {} : { 'data-c': String(n.attrs.c) }),
        ...(n.attrs.g === null ? {} : { 'data-g': String(n.attrs.g) }),
        ...(n.attrs.d ? { 'data-d': String(n.attrs.d) } : {}) }, 0],
    },
    text: {},
  },
  marks: {
    bold: {
      parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: el => el.style.fontWeight !== 'normal' && null },
        { style: 'font-weight', getAttrs: v => /^(bold|[6-9]\d\d)$/.test(v) && null }],
      toDOM: () => ['strong', 0],
    },
    italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }, { style: 'font-style=italic' }], toDOM: () => ['em', 0] },
    underline: { parseDOM: [{ tag: 'u' }, { style: 'text-decoration=underline' }], toDOM: () => ['u', 0] },
    strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { style: 'text-decoration=line-through' }], toDOM: () => ['s', 0] },
  },
});

const CODES = { b: 'bold', i: 'italic', u: 'underline', s: 'strike' };
const codeOf = Object.fromEntries(Object.entries(CODES).map(([k, v]) => [v, k]));

function lineNode({ id = null, t = '', c = null, m, g = null, d = 0 }) {
  const parts = [];
  let at = 0;
  const add = (end, codes) => {
    if (end <= at) return;
    parts.push(memoSchema.text(t.slice(at, end), [...codes].map(k => memoSchema.marks[CODES[k]]).filter(Boolean).map(k => k.create())));
    at = end;
  };
  for (const [from, to, codes] of m ?? []) {
    add(Math.min(from, t.length), '');
    add(Math.min(to, t.length), codes);
  }
  add(t.length, '');
  return memoSchema.node('line', { id, c, g, d }, parts);
}

export const linesToDoc = lines =>
  memoSchema.node('doc', null, (lines.length ? lines : [{ id: crypto.randomUUID() }]).map(lineNode));

export function docToLines(doc) {
  const lines = [];
  doc.forEach((node) => {
    const m = [];
    node.forEach((child, offset) => {
      const codes = child.marks.map(k => codeOf[k.type.name]).sort().join('');
      if (codes) m.push([offset, offset + child.nodeSize, codes]);
    });
    const { id, c, g, d } = node.attrs;
    lines.push({ id, t: node.textContent, c, ...(m.length ? { m } : {}), ...(g === null ? {} : { g }), ...(d ? { d } : {}) });
  });
  return lines;
}

// 붙여넣은 글: 줄바꿈마다 한 줄 (빈 줄도 그대로)
export function textToSlice(text) {
  const nodes = text.replace(/\r\n?/g, '\n').split('\n').map(t => lineNode({ t }));
  return new Slice(Fragment.from(nodes), 1, 1);
}

// 접고 펴기만 했는지 — 읽느라 접은 것으로 목록 맨 위로 올라오지 않게
export const sameButFolds = (a, b) => {
  const key = lines => JSON.stringify(lines.map(l => [l.id, l.t, l.c, l.m ?? [], l.g == null, l.d ?? 0]));
  return key(a) === key(b);
};

// 문서의 줄들: 위치와, 접힌 토글 안이라 안 보이는지
export function rows(doc) {
  const out = [];
  let closed = null; // 접힌 토글의 깊이
  doc.forEach((node, pos, index) => {
    const { d, g } = node.attrs;
    if (closed !== null && d <= closed) closed = null;
    out.push({ node, pos, index, hidden: closed !== null });
    if (closed === null && g === false) closed = d;
  });
  return out;
}

// index 줄에 딸린 내용이 끝나는 자리 (다음 줄 번호)
export function subtreeEnd(doc, index) {
  const { d } = doc.child(index).attrs;
  let i = index + 1;
  while (i < doc.childCount && doc.child(i).attrs.d > d) i++;
  return i;
}
