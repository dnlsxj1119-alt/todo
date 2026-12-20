import { googleCalendarTokenKey, googleCalendarRefreshKey } from '../hooks/useAuth';
import { addDays } from '../utils/dateUtils';
import { supabase } from './supabase';
import { readStored, writeStored, removeStored } from '../utils/safeStorage';

export function readToken(userId) {
  try {
    const raw = readStored(googleCalendarTokenKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || parsed.expiresAt < Date.now()) return null;
    return parsed.token;
  } catch {
    return null;
  }
}

export function hasRefreshToken(userId) {
  return !!readStored(googleCalendarRefreshKey(userId));
}

export function isGoogleConnected(userId) {
  return !!readToken(userId) || hasRefreshToken(userId);
}

// access token이 만료됐을 때, 저장해둔 refresh token으로 서버(Edge Function)에서
// 새 access token을 조용히 재발급받는다 (사용자가 다시 로그인할 필요 없음)
export async function refreshAccessToken(userId) {
  const refreshToken = readStored(googleCalendarRefreshKey(userId));
  if (!refreshToken) return null;
  try {
    const { data, error } = await supabase.functions.invoke('refresh-google-token', {
      body: { refresh_token: refreshToken },
    });
    if (error || !data?.access_token) return null;
    const expiresAt = Date.now() + Math.max(60, (data.expires_in ?? 3300) - 120) * 1000;
    writeStored(googleCalendarTokenKey(userId), JSON.stringify({ token: data.access_token, expiresAt }));
    return data.access_token;
  } catch {
    return null;
  }
}

export async function getValidToken(userId) {
  return readToken(userId) ?? (await refreshAccessToken(userId));
}

// 동기화 결과를 화면(useGoogleCalendar)에 알리는 통로.
// 예전엔 실패해도 console 에만 남겨서, 사이드바는 '연동됨'인데 구글엔 아무것도 안 올라가는 상태를
// 사용자가 알 길이 없었다. (refresh token 이 죽어도 재발급 실패 → null → 조용히 넘어갔다)
export const GOOGLE_SYNC_EVENT = 'google-calendar-sync';
export const GOOGLE_SYNC_EXPIRED_MSG = '구글 로그인이 만료됐어요. 다시 연결해 주세요.';
export const GOOGLE_SYNC_FAILED_MSG = '구글 캘린더에 반영하지 못했어요.';
function notifySync(detail) {
  try { window.dispatchEvent(new CustomEvent(GOOGLE_SYNC_EVENT, { detail })); } catch { /* 테스트 환경 등 */ }
}

// 401을 받으면 refresh token으로 한 번 재발급받아 재시도한다
export async function fetchWithAuth(url, token, userId, options = {}) {
  let currentToken = token;
  const build = (t) => ({ ...options, headers: { ...(options.headers ?? {}), Authorization: `Bearer ${t}` } });
  let res = await fetch(url, build(currentToken));
  if (res.status === 401) {
    currentToken = await refreshAccessToken(userId);
    if (!currentToken) return res;
    res = await fetch(url, build(currentToken));
  }
  return res;
}

// 앱 아이템(일정)을 구글 캘린더 이벤트 body 형태로 변환
function itemToGoogleEvent(item) {
  if (!item.date) return null;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const body = { summary: item.title || '(제목 없음)' };
  if (item.description) body.description = item.description;

  if (item.time) {
    const endDate = item.endDate || item.date;
    let endTime = item.endTime;
    if (!endTime) {
      const [h, m] = item.time.split(':').map(Number);
      const d = new Date(2000, 0, 1, h, m + 60);
      endTime = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    // 끝이 시작과 같거나 앞서면 구글이 400(timeRangeEmpty)으로 거절해 저장할 때마다 오류 창이 뜬다.
    // 이런 일정은 구글에 안 올린다 (사용자 결정: 「경진대회 마무리」처럼 올릴 필요 없는 일정이었다)
    if (`${endDate}T${endTime}` <= `${item.date}T${item.time}`) return null;
    body.start = { dateTime: `${item.date}T${item.time}:00`, timeZone };
    body.end = { dateTime: `${endDate}T${endTime}:00`, timeZone };
  } else {
    // 구글의 all-day 종료일은 배타적(exclusive)이라 실제 종료일 다음날로 지정
    const exclusiveEnd = addDays(item.endDate || item.date, 1);
    body.start = { date: item.date };
    body.end = { date: exclusiveEnd };
  }
  return body;
}

// PATCH 는 보내지 않은 필드를 그대로 남긴다. 그런데 구글 이벤트의 start/end 는
// `date`(종일) 와 `dateTime`(시간 지정) 중 하나만 있어야 한다.
// 그래서 종일 → 시간 지정으로 바꾸면 기존 `date` 가 남아 둘이 함께 있는 잘못된 값이 되고,
// 구글이 400 을 내거나 예전 종일 일정 그대로 남는다
// (실제로 "시간 없이 만든 일정에 시간을 넣었는데 구글엔 그대로"인 문제가 났다).
// → 쓰지 않는 쪽을 null 로 명시해서 지운다. 생성(POST)에는 붙이지 않는다.
function clearUnusedTimeFields(body) {
  if (!body) return body;
  const fix = (v) => {
    if (!v) return v;
    if (v.dateTime) return { ...v, date: null };
    if (v.date) return { ...v, dateTime: null, timeZone: null };
    return v;
  };
  return { ...body, start: fix(body.start), end: fix(body.end) };
}

const EVENTS_BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

export async function createGoogleEvent(userId, item) {
  const token = await getValidToken(userId);
  if (!token) return null;
  const body = itemToGoogleEvent(item);
  if (!body) return null;
  const res = await fetchWithAuth(EVENTS_BASE, token, userId, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw Object.assign(new Error(`구글 캘린더 생성 실패 (${res.status}) ${detail}`.trim()), { status: res.status });
  }
  return res.json();
}

export async function updateGoogleEvent(userId, eventId, item) {
  const token = await getValidToken(userId);
  if (!token) return null;
  const body = clearUnusedTimeFields(itemToGoogleEvent(item));
  if (!body) return null;
  const url = `${EVENTS_BASE}/${encodeURIComponent(eventId)}`;
  const res = await fetchWithAuth(url, token, userId, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 404 || res.status === 410) {
    // 구글 쪽에서 이미 삭제된 이벤트라면 새로 생성
    return createGoogleEvent(userId, item);
  }
  // 왜 실패했는지 모르면 손댈 수가 없어서 응답 본문까지 남긴다
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw Object.assign(new Error(`구글 캘린더 수정 실패 (${res.status}) ${detail}`.trim()), { status: res.status });
  }
  return res.json();
}

// 구글에 그 이벤트가 아직 있는지. 없음(404/410) 또는 구글에서 삭제됨(status cancelled)이면 false.
// 다른 계정의 토큰으로 만든 이벤트도 지금 계정에선 404 라 false 가 된다.
// 네트워크 오류 등 판단이 안 되면 null (그대로 둔다).
export async function googleEventExists(userId, eventId) {
  const token = await getValidToken(userId);
  if (!token) return null;
  const url = `${EVENTS_BASE}/${encodeURIComponent(eventId)}`;
  const res = await fetchWithAuth(url, token, userId);
  if (res.status === 404 || res.status === 410) return false;
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data ? data.status !== 'cancelled' : null;
}

// 지웠으면(또는 이미 없으면) true, 토큰이 없어 시도도 못 했으면 false
export async function deleteGoogleEvent(userId, eventId) {
  const token = await getValidToken(userId);
  if (!token) return false;
  const url = `${EVENTS_BASE}/${encodeURIComponent(eventId)}`;
  const res = await fetchWithAuth(url, token, userId, { method: 'DELETE' });
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw Object.assign(new Error(`구글 캘린더 삭제 실패 (${res.status})`), { status: res.status });
  }
  return true;
}

// ── 연동이 끊긴 동안 생긴 수정·삭제 (2026-12-20 사용자 요청) ──
// 새로 만든 일정은 구글 이벤트 ID 가 없어서 다시 연동되면 syncMissingGoogleEvents 가 찾아 올리지만,
// 이미 올라간 일정을 끊긴 동안 고치거나 지우면 ID 로는 티가 안 나 구글에 예전 내용이 그대로 남았다.
// 그래서 끊긴 동안 반영 못 한 것을 적어 두고, 연동된 뒤 자동 동기화 때 반영한다.
// 서버(public.google_sync_queue, 본인 행만 RLS)에 적어 폰에서 고친 걸 PC 에서 열어도 반영되게 한다.
// 테이블이 없거나(마이그레이션 미실행) 서버에 못 쓰면 기기(localStorage)에 적는다 — 그 기기에서 열면 반영된다.
const QUEUE_TABLE = 'google_sync_queue';
const pendingKey = (userId) => `googlePending:${userId}`;

function isMissingTable(error) {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  return /relation .* does not exist|Could not find the table/i.test(String(error.message ?? ''));
}
let warnedQueueMissing = false;
function logQueueError(op, error) {
  if (!isMissingTable(error)) { console.error(`[${QUEUE_TABLE} ${op}]`, error); return; }
  if (warnedQueueMissing) return;
  warnedQueueMissing = true;
  console.warn(`[${QUEUE_TABLE}] 테이블이 없어 기기에만 적어요. supabase/migrations/20261220_google_sync_queue.sql 을 실행하세요.`);
}

function readLocalPending(userId) {
  try {
    const v = JSON.parse(readStored(pendingKey(userId)) ?? 'null');
    return { update: Array.isArray(v?.update) ? v.update : [], delete: Array.isArray(v?.delete) ? v.delete : [] };
  } catch {
    return { update: [], delete: [] };
  }
}

function writeLocalPending(userId, p) {
  if (!p.update.length && !p.delete.length) removeStored(pendingKey(userId));
  else writeStored(pendingKey(userId), JSON.stringify(p));
}

async function markPending(userId, kind, value) {
  if (!userId || value == null) return;
  const ref = String(value);
  try {
    const { error } = await supabase
      .from(QUEUE_TABLE)
      .upsert({ user_id: userId, kind, ref }, { onConflict: 'user_id,kind,ref', ignoreDuplicates: true });
    if (!error) return;
    logQueueError('insert', error);
  } catch (err) {
    console.error(`[${QUEUE_TABLE} insert]`, err);
  }
  const p = readLocalPending(userId);
  if (!p[kind].includes(ref)) { p[kind].push(ref); writeLocalPending(userId, p); }
}

// 서버 + 이 기기에 적힌 것을 합쳐서 { update: [itemId], delete: [eventId] }
export async function readPendingGoogle(userId) {
  const p = readLocalPending(userId);
  try {
    const { data, error } = await supabase.from(QUEUE_TABLE).select('kind, ref').eq('user_id', userId);
    if (error) logQueueError('select', error);
    (data ?? []).forEach(({ kind, ref }) => {
      if ((kind === 'update' || kind === 'delete') && !p[kind].includes(ref)) p[kind].push(ref);
    });
  } catch (err) {
    console.error(`[${QUEUE_TABLE} select]`, err);
  }
  return p;
}

// 반영을 마친 것만 뺀다 (기기 것은 그사이 새로 적힌 게 남도록 다시 읽어서)
export async function clearPendingGoogle(userId, { update = [], delete: del = [] }) {
  const local = readLocalPending(userId);
  writeLocalPending(userId, {
    update: local.update.filter(id => !update.includes(id)),
    delete: local.delete.filter(id => !del.includes(id)),
  });
  for (const [kind, refs] of [['update', update], ['delete', del]]) {
    if (!refs.length) continue;
    try {
      const { error } = await supabase.from(QUEUE_TABLE).delete().eq('user_id', userId).eq('kind', kind).in('ref', refs);
      if (error) logQueueError('delete', error);
    } catch (err) {
      console.error(`[${QUEUE_TABLE} delete]`, err);
    }
  }
}

// 나중에 다시 해 볼 만한 실패인가: 연동 끊김(401)·일시 오류(429/5xx)·네트워크(상태 없음).
// 400/403 처럼 다시 해도 똑같이 실패할 건 버린다 — 안 그러면 앱을 열 때마다 헛되이 다시 보낸다.
export function isRetryableGoogleError(err) {
  const st = err?.status;
  return !st || st === 401 || st === 429 || st >= 500;
}

// 앱에서 지운 일정의 구글 이벤트를 지운다. 연동이 끊겨 있거나 실패하면 적어 두었다가 다시 연동되면 지운다.
export async function deleteGoogleEventOrQueue(userId, eventId) {
  try {
    if (await deleteGoogleEvent(userId, eventId)) return;
  } catch (err) {
    console.error('구글 캘린더 이벤트 삭제 실패', err);
    if (!isRetryableGoogleError(err)) return;
  }
  markPending(userId, 'delete', eventId);
}

// 앱 아이템 저장(추가/수정) 전에 호출: 필요하면 구글 캘린더에 생성/수정/삭제를 반영하고
// 새 googleEventId를 포함한 아이템을 돌려준다. 구글 연동이 안 돼 있으면 아무 것도 하지 않는다.
export async function applyGoogleSync(userId, prevItem, nextItem) {
  const isSchedule = nextItem.type === 'schedule';
  const existingId = nextItem.googleEventId ?? prevItem?.googleEventId ?? null;

  if (!isSchedule) {
    if (existingId) deleteGoogleEventOrQueue(userId, existingId);
    return { ...nextItem, googleEventId: null };
  }

  // 이미 구글에 올라간 일정을 지금 못 고치면 적어 둔다 (ID 없는 새 일정은 따로 찾아 올리므로 안 적는다)
  const queueUpdate = () => { if (existingId) markPending(userId, 'update', nextItem.id); };

  if (!isGoogleConnected(userId)) {
    queueUpdate();
    return { ...nextItem, googleEventId: existingId };
  }

  // 저장소엔 토큰이 있는데 재발급이 안 되면(refresh token 만료·철회) 연동이 죽은 것 → 화면에 알린다
  if (!(await getValidToken(userId))) {
    queueUpdate();
    notifySync({ ok: false, expired: true, message: GOOGLE_SYNC_EXPIRED_MSG });
    return { ...nextItem, googleEventId: existingId };
  }

  try {
    let result;
    if (existingId) {
      const updated = await updateGoogleEvent(userId, existingId, nextItem);
      result = { ...nextItem, googleEventId: updated?.id ?? existingId };
    } else {
      const created = await createGoogleEvent(userId, nextItem);
      result = { ...nextItem, googleEventId: created?.id ?? null };
    }
    notifySync({ ok: true });
    return result;
  } catch (err) {
    console.error('구글 캘린더 동기화 실패', err);
    if (isRetryableGoogleError(err)) queueUpdate();
    // 401 은 연동이 죽은 것(다시 연결로 해결). 그 밖(400 잘못된 시간, 403 권한 등)은 그 일정만의 문제라
    // '연동 끊김'으로 보이면 안 된다 — 다시 연결해도 안 풀려서 사용자가 헤맸다.
    if (err?.status === 401) {
      notifySync({ ok: false, expired: true, message: GOOGLE_SYNC_EXPIRED_MSG });
    } else {
      const title = nextItem.title ? `「${nextItem.title}」 ` : '';
      notifySync({ ok: false, message: `${title}${GOOGLE_SYNC_FAILED_MSG} (${err?.message ?? '알 수 없는 오류'})` });
    }
    return { ...nextItem, googleEventId: existingId };
  }
}
