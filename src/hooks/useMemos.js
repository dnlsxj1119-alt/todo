import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useResyncTick } from './useResyncTick';
import { isBlank, trashCutoff } from '../utils/memoRules';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';

// ✏️ 메모 (memos 테이블). 메모는 적은 글이 사라지면 안 되므로 다른 훅보다 저장을 조심한다:
// - id 를 앱에서 만들어 저장 응답을 기다리지 않고 바로 이어 쓴다.
// - 저장에 실패한 메모는 pending 에 남겨 두고, 화면 복귀·인터넷 재연결 때 다시 저장한다.
//   그동안 서버에서 다시 읽어 와도 아직 못 올린 메모는 덮어쓰지 않는다. 앱을 꺼도 남도록 기기에도 적어 둔다.
// - 같은 메모의 저장은 한 번에 하나씩만 보낸다(먼저 보낸 옛 글이 나중에 도착해 새 글을 덮는 것 방지).

function toLocal(row) {
  return {
    id: row.id,
    lines: Array.isArray(row.lines) ? row.lines : [],
    category: row.category ?? 'none',
    auto: row.category_auto ?? true,
    why: row.category_why ?? '',
    pinned: !!row.pinned,
    reviewStep: row.review_step ?? 0,
    reviewOn: row.review_on ?? null,
    reviewedOn: row.reviewed_on ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at, // 값이 있으면 휴지통
  };
}

function toRow(m, userId) {
  return {
    id: m.id,
    user_id: userId,
    lines: m.lines,
    category: m.category,
    category_auto: m.auto,
    category_why: m.why ?? '',
    pinned: m.pinned,
    review_step: m.reviewStep,
    review_on: m.reviewOn,
    reviewed_on: m.reviewedOn,
    created_at: m.createdAt,
    updated_at: m.updatedAt,
    ...(m.deletedAt === undefined ? {} : { deleted_at: m.deletedAt }),
  };
}

function isMissingTableError(error) {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = String(error.message ?? '');
  return /memos/.test(msg) && /(does not exist|relation|schema)/i.test(msg);
}

const HOUR = 3600000;
const backupKey = userId => `memoPending:${userId}`;

export function useMemos(userId) {
  const resync = useResyncTick();
  const [all, setAll] = useState([]);                // 휴지통에 있는 것까지
  const [ready, setReady] = useState(true);          // false = 테이블이 아직 없음
  const [loaded, setLoaded] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const ref = useRef([]);
  const pending = useRef(new Set());  // 아직 서버에 못 올린 메모 id
  const busy = useRef(new Set());     // 지금 올리는 중인 메모 id
  const deleted = useRef(new Set());  // 지운 메모 id (늦게 도착한 옛 응답이 되살리지 않게)
  const swept = useRef(false);        // 앱을 연 뒤 빈 메모를 한 번 치웠는지
  const sent = useRef(new Set());     // 내가 보낸 저장 시각 — 실시간으로 되돌아온 내 변경은 무시한다

  // ref 와 state 를 같이 바꾼다. 연달아 고칠 때 렌더를 기다리지 않고 최신 값을 읽으려고.
  const apply = useCallback((fn) => {
    ref.current = fn(ref.current);
    setAll(ref.current);
  }, []);

  const backup = useCallback(() => {
    const left = ref.current.filter(m => pending.current.has(m.id));
    if (left.length) writeStored(backupKey(userId), JSON.stringify(left));
    else removeStored(backupKey(userId));
  }, [userId]);

  const push = useCallback(async (id) => {
    pending.current.add(id);
    if (busy.current.has(id)) return; // 올리는 중이면 끝난 뒤 아래 반복문이 최신 글로 한 번 더 올린다
    busy.current.add(id);
    let ok = true;
    while (pending.current.has(id)) {
      const memo = ref.current.find(m => m.id === id);
      pending.current.delete(id);
      if (!memo) break;
      sent.current.add(Date.parse(memo.updatedAt));
      let error;
      try {
        ({ error } = await supabase.from('memos').upsert(toRow(memo, userId)));
      } catch (e) { error = e; }
      if (error) {
        console.error('[memo save]', error);
        if (isMissingTableError(error)) setReady(false);
        if (!deleted.current.has(id)) pending.current.add(id);
        ok = false;
        break;
      }
    }
    busy.current.delete(id);
    // 올리는 사이에 지웠으면 방금 올린 것도 지운다
    if (deleted.current.has(id)) await supabase.from('memos').delete().eq('id', id);
    setSaveFailed(!ok || [...pending.current].some(p => !busy.current.has(p)));
    backup();
  }, [userId, backup]);

  const retrySave = useCallback(() => { [...pending.current].forEach(push); }, [push]);

  // 공유 브라우저에서 계정을 바꾸면 앞 계정의 메모·저장 대기 목록을 비우고, 이 계정이 못 올린 것을 되살린다
  useEffect(() => {
    if (!userId) return;
    pending.current.clear();
    deleted.current.clear();
    let left = [];
    try { left = JSON.parse(readStored(backupKey(userId)) ?? '[]'); } catch { /* 깨진 값은 버린다 */ }
    left.forEach(m => pending.current.add(m.id));
    apply(() => left);
    swept.current = false;
    setLoaded(false);
  }, [userId, apply]);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    retrySave();
    supabase
      .from('memos')
      .select('*')
      .order('created_at', { ascending: false })
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) {
          if (isMissingTableError(error)) setReady(false);
          else console.error('[memos load]', error);
        }
        if (data) {
          setReady(true);
          const mine = id => pending.current.has(id) || busy.current.has(id);
          // 치울 것: 휴지통에서 30일이 지난 메모, 그리고 비운 채 앱을 닫아 남은 빈 메모(처음 열 때만 — 지금 쓰는 중일 수 있어서).
          // 다른 기기에서 그사이 되살리거나 글을 적었으면 지우지 않게 서버에서 조건을 한 번 더 본다.
          const cutoff = trashCutoff();
          const expired = data.filter(r => !mine(r.id) && r.deleted_at && Date.parse(r.deleted_at) < Date.parse(cutoff));
          const blank = swept.current ? [] : data.filter(r => !mine(r.id) && !r.deleted_at
            && Array.isArray(r.lines) && isBlank(r.lines) && Date.now() - Date.parse(r.updated_at) > HOUR);
          swept.current = true;
          const report = ({ error: e }) => { if (e) console.error('[memos sweep]', e); };
          if (expired.length) supabase.from('memos').delete().eq('user_id', userId).lt('deleted_at', cutoff).then(report);
          blank.forEach(r => supabase.from('memos').delete().eq('id', r.id).eq('updated_at', r.updated_at).then(report));
          const gone = new Set([...expired, ...blank].map(r => r.id));
          apply(prev => [
            ...prev.filter(m => mine(m.id)),
            ...data.filter(r => !gone.has(r.id) && !mine(r.id) && !deleted.current.has(r.id)).map(toLocal),
          ]);
        }
        setLoaded(true);
      });
    return () => { alive = false; };
  }, [userId, resync, apply, retrySave]);

  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel('memos-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'memos' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          const id = payload.old.id;
          if (!pending.current.has(id) && !busy.current.has(id)) apply(prev => prev.filter(m => m.id !== id));
          return;
        }
        const n = payload.new;
        if (sent.current.has(Date.parse(n.updated_at)) || deleted.current.has(n.id)) return;
        // 긴 메모는 실시간 알림에 내용이 빠져 올 수 있다 → 빠졌으면 갖고 있던 내용을 유지
        if (!Array.isArray(n.lines)) return;
        if (pending.current.has(n.id) || busy.current.has(n.id)) return;
        const row = toLocal(n);
        apply(prev => prev.some(m => m.id === row.id) ? prev.map(m => m.id === row.id ? row : m) : [row, ...prev]);
      })
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [userId, apply]);

  const addMemo = useCallback((data) => {
    const now = new Date().toISOString();
    const memo = {
      id: crypto.randomUUID(), pinned: false, auto: true, why: '',
      reviewStep: 0, reviewOn: null, reviewedOn: null, createdAt: now, ...data, updatedAt: now,
    };
    deleted.current.delete(memo.id); // 삭제 되돌리기는 같은 id 로 다시 넣는다
    apply(prev => [memo, ...prev.filter(m => m.id !== memo.id)].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
    push(memo.id);
    return memo;
  }, [apply, push]);

  // patch 는 바꿀 값이거나, 지금 메모를 받아 바꿀 값을 돌려주는 함수
  const updateMemo = useCallback((id, patch) => {
    if (!ref.current.some(m => m.id === id)) return;
    apply(prev => prev.map(m => m.id === id
      ? { ...m, updatedAt: new Date().toISOString(), ...(typeof patch === 'function' ? patch(m) : patch) }
      : m));
    push(id);
  }, [apply, push]);

  // 렌더를 기다리지 않은 지금 값 (방금 저장한 줄을 바로 할일로 만들 때)
  const getMemo = useCallback(id => ref.current.find(m => m.id === id), []);

  // 완전히 지운다. 보통의 삭제는 deletedAt 을 적어 휴지통으로 보내는 것
  const deleteMemo = useCallback(async (id) => {
    const snapshot = ref.current.find(m => m.id === id);
    if (!snapshot) return;
    deleted.current.add(id);
    pending.current.delete(id);
    apply(prev => prev.filter(m => m.id !== id));
    backup();
    if (busy.current.has(id)) return; // push 가 끝나면서 지운다
    const { error } = await supabase.from('memos').delete().eq('id', id);
    if (!deleted.current.has(id)) { push(id); return; } // 지우는 사이에 '되돌리기'를 눌렀다
    if (error) {
      console.error('[deleteMemo]', error);
      deleted.current.delete(id);
      apply(prev => prev.some(m => m.id === id) ? prev : [snapshot, ...prev]);
      window.alert('메모 삭제 실패: ' + error.message);
    }
  }, [apply, push, backup]);

  const memos = useMemo(() => all.filter(m => !m.deletedAt), [all]);
  const trash = useMemo(() => all.filter(m => m.deletedAt)
    .sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt)), [all]);

  return { memos, trash, ready, loaded, saveFailed, retrySave, getMemo, addMemo, updateMemo, deleteMemo };
}
