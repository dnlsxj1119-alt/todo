import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useResyncTick } from './useResyncTick';

// 🎂 생일 (birthdays 테이블). 월/일만 저장하고 해마다의 날짜는 utils/birthdays.js 가 계산한다.

function toLocal(row) {
  return {
    id: row.id,
    name: row.name,
    month: row.month,
    day: row.day,
    lunar: !!row.lunar,
  };
}

function toRow(data, userId) {
  return {
    user_id: userId,
    name: data.name,
    month: data.month,
    day: data.day,
    lunar: !!data.lunar,
  };
}

// 마이그레이션(20261206_birthdays.sql)을 아직 안 돌린 환경에서도 앱이 죽지 않게,
// '그런 테이블 없음' 오류는 조용히 빈 목록으로 넘긴다 (useGoals 와 같은 방식).
function isMissingTableError(error) {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const msg = String(error.message ?? '');
  return /birthdays/.test(msg) && /(does not exist|relation|schema)/i.test(msg);
}

const MISSING_MSG = '생일 테이블이 아직 없어요. supabase/migrations/20261206_birthdays.sql 을 Supabase SQL Editor 에서 실행해 주세요.';

export function useBirthdays(userId) {
  const resync = useResyncTick();
  const [birthdays, setBirthdays] = useState([]);
  const [ready, setReady] = useState(true); // false = 테이블이 아직 없음
  const ref = useRef([]);
  ref.current = birthdays;

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    supabase
      .from('birthdays')
      .select('*')
      .order('created_at', { ascending: true })
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) {
          if (isMissingTableError(error)) setReady(false);
          else console.error('[birthdays load]', error);
        }
        if (data) setBirthdays(data.map(toLocal));
      });
    return () => { alive = false; };
  }, [userId, resync]);

  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel('birthdays-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'birthdays' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setBirthdays(prev => prev.filter(b => b.id !== payload.old.id));
          return;
        }
        const row = toLocal(payload.new);
        setBirthdays(prev => {
          const i = prev.findIndex(b => b.id === row.id);
          if (i === -1) return [...prev, row];
          const next = [...prev];
          next[i] = row;
          return next;
        });
      })
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [userId]);

  // 한 명이든 여러 명이든 한 번에 넣는다. 넣은 개수를 돌려준다(실패하면 0).
  const addBirthdays = useCallback(async (list) => {
    if (!list?.length) return 0;
    const { data, error } = await supabase
      .from('birthdays').insert(list.map(b => toRow(b, userId))).select();
    if (error) {
      console.error('[addBirthdays]', error);
      if (isMissingTableError(error)) setReady(false);
      window.alert(isMissingTableError(error) ? MISSING_MSG : '생일 저장 실패: ' + error.message);
      return 0;
    }
    const rows = (data ?? []).map(toLocal);
    setBirthdays(prev => [...prev, ...rows.filter(r => !prev.some(b => b.id === r.id))]);
    return rows.length;
  }, [userId]);

  const updateBirthday = useCallback(async (id, patch) => {
    const current = ref.current.find(b => b.id === id);
    if (!current) return;
    const merged = { ...current, ...patch };
    setBirthdays(prev => prev.map(b => b.id === id ? merged : b));
    const { error } = await supabase.from('birthdays').update(toRow(merged, userId)).eq('id', id);
    if (error) {
      console.error('[updateBirthday]', error);
      setBirthdays(prev => prev.map(b => b.id === id ? current : b));
      window.alert('생일 수정 실패: ' + error.message);
    }
  }, [userId]);

  const deleteBirthday = useCallback(async (id) => {
    const snapshot = ref.current.find(b => b.id === id);
    setBirthdays(prev => prev.filter(b => b.id !== id));
    const { error } = await supabase.from('birthdays').delete().eq('id', id);
    if (error) {
      // 삭제가 실패했는데 화면에서만 사라지면 새로고침 때 되살아나 혼란스럽다 → 즉시 복구
      console.error('[deleteBirthday]', error);
      if (snapshot) setBirthdays(prev => prev.some(b => b.id === id) ? prev : [...prev, snapshot]);
      window.alert('생일 삭제 실패: ' + error.message);
    }
  }, []);

  return { birthdays, ready, addBirthdays, updateBirthday, deleteBirthday };
}
