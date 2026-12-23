import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'jsr:@supabase/supabase-js@2';

// 할 일 푸시 알림 — pg_cron 이 **10분마다** 부른다 (supabase/migrations/20261015_push_cron_10min.sql).
//
//  · 8시 정각      : 아침 브리핑 — 오늘 🟢일정 + 남은 할 일
//  · 9~22시 정각   : 남은 할 일이 있으면 매시간. 다 끝내면 그날은 더 안 온다(보낼 게 없으니까).
//  · 10분마다      : 시간을 정해 둔 오늘 항목(할일·🟢일정)이 LEAD_MINUTES 뒤에 시작하면 "⏰ 30분 뒤" 알림.
//                   10분 단위 칸(slot)으로 창을 잡아서, 크론이 1~2분 늦어도 한 번만·빠짐없이 보낸다.
//
// '남은 할 일' = 할일(+옛 '매우중요')과 카테고리 태스크 중 완료·취소가 아니고, 계획일이나 마감일이 **오늘**인 것.
//   오늘 전 할 일은 알리지 않는다(사용자 요청) — 개수에도, 매시 알림을 보낼지 정하는 데에도 안 들어간다.
//   단 계획일이 지났어도 마감이 오늘이면(또는 그 반대) 오늘 할 일로 본다.
//   완료 처리한 카테고리에 속한 것은 뺀다(목록에서도 아카이브라 안 보인다).
//
// 사용자는 한국에 있으므로 '오늘'과 시각은 한국 시간(UTC+9, 서머타임 없음)으로 계산한다.
//
// 배포: verify_jwt 를 끈다(cron 은 사용자 토큰이 없다). 대신 x-cron-secret 헤더로 막는다.
// 비밀값: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET (SUPABASE_URL / SERVICE_ROLE_KEY 는 기본 제공)
//
// 수동 테스트: body 에 { "hour": 8 } 를 넣으면 그 시각 정각인 것처럼(매시 알림), { "at": "13:30" } 을 넣으면
// 그 시각인 것처럼(⏰ 미리 알림: 14:00~14:09 항목) 바로 보낸다.
// 모양 시험: hour 와 함께 "title" / "text" 를 넣으면 매시 알림의 제목/본문을 그 글자로 바꿔 보낸다(크론은 안 쓴다).

const BRIEFING_HOUR = 8;
const LAST_HOUR = 22;
const LEAD_MINUTES = 30;        // 시작 몇 분 전에 알릴지 (사용자 요청: 30분)
const SLOT_MINUTES = 10;        // 크론 주기와 같아야 한다 (*/10)
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

type Todo = { title: string; priority: number; date: string | null; due: string | null; time: string };
type Schedule = { title: string; time: string; date: string; endDate: string };
type Timed = { title: string; time: string; type: string };

function kstNow() {
  const d = new Date(Date.now() + KST_OFFSET_MS);
  return { today: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

const hhmm = (mins: number) => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const toMins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };

// ⏰ 미리 알림 대상: 오늘, 시간이 있고, 끝내지 않은 할일·🟢일정 중 [slot+LEAD, slot+LEAD+SLOT) 에 시작하는 것.
// 여러 날 일정은 시작일에만. 카테고리 태스크는 시간이 없어서 대상이 아니다.
async function loadUpcoming(db: ReturnType<typeof createClient>, userId: string, today: string, slotStartMin: number) {
  const fromMin = slotStartMin + LEAD_MINUTES;
  if (fromMin + SLOT_MINUTES > 24 * 60) return [] as Timed[]; // 자정을 넘기는 창은 없다(23:30 이후 시작 항목은 알리지 않는다)
  const from = hhmm(fromMin);
  const to = hhmm(fromMin + SLOT_MINUTES);
  const { data, error } = await db.from('items')
    .select('title, type, status, completed, time')
    .eq('user_id', userId)
    .eq('date', today)
    .gte('time', from)
    .lt('time', to);
  if (error) throw error;
  return (data ?? [])
    .filter(it => it.time && !isArchived(it.status) && !it.completed)
    .map(it => ({ title: it.title, time: it.time as string, type: it.type as string }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

function buildUpcomingMessage(list: Timed[]) {
  if (!list.length) return null;
  const mark = (t: Timed) => (t.type === 'schedule' ? '🟢' : '🟣');
  const lines = list.map(t => `${t.time} ${mark(t)} ${t.title}`);
  const title = list.length === 1
    ? `⏰ ${LEAD_MINUTES}분 뒤 ${list[0].time} — ${list[0].title}`
    : `⏰ ${LEAD_MINUTES}분 뒤 시작 ${list.length}개`;
  return { title, body: list.length === 1 ? '' : lines.join('\n'), tag: 'flow-upcoming' };
}

const isArchived = (s: string | null | undefined) => s === 'done' || s === 'cancelled';
const normPrio = (v: unknown) => { const n = Number(v); return n === 1 || n === 2 || n === 3 ? n : 0; };

// 중요도 높은 것 먼저 → 같으면 이른 날짜 것 먼저.
function sortTodos(list: Todo[]) {
  const key = (t: Todo) => [t.date, t.due].filter(Boolean).sort()[0] ?? '9999';
  return list.sort((a, b) => b.priority - a.priority || key(a).localeCompare(key(b)));
}

// 시간은 계획일에 딸린 값이라 계획일이 오늘일 때만 쓴다(마감만 오늘인 할 일은 시간 없는 것으로 본다).
const todoTime = (t: Todo, today: string) => (t.date === today ? t.time : '');

function scheduleLine(s: Schedule, today: string) {
  if (s.date !== today) return `↩ ${s.title}`;      // 어제부터 이어지는 여러 날 일정
  return s.time ? `${s.time} ${s.title}` : `종일 ${s.title}`;
}

async function loadUser(db: ReturnType<typeof createClient>, userId: string, today: string) {
  const [itemsRes, schedRes, projRes] = await Promise.all([
    db.from('items')
      .select('title, type, status, completed, priority, date, time, due_date, project_id')
      .eq('user_id', userId)
      .in('type', ['todo', 'education'])
      .or(`date.eq.${today},due_date.eq.${today}`),
    db.from('items')
      .select('title, status, completed, date, time, end_date')
      .eq('user_id', userId)
      .eq('type', 'schedule')
      .or(`date.eq.${today},and(date.lt.${today},end_date.gte.${today})`),
    db.from('projects')
      .select('id, tasks, force_completed')
      .eq('user_id', userId),
  ]);
  for (const r of [itemsRes, schedRes, projRes]) if (r.error) throw r.error;

  const doneCat = new Set((projRes.data ?? []).filter(p => p.force_completed).map(p => p.id));

  const todos: Todo[] = [];
  for (const it of itemsRes.data ?? []) {
    const status = it.status || (it.completed ? 'done' : 'todo');
    if (isArchived(status) || it.completed) continue;
    if (it.project_id != null && doneCat.has(it.project_id)) continue;
    todos.push({ title: it.title, priority: normPrio(it.priority), date: it.date, due: it.due_date, time: it.time ?? '' });
  }
  for (const p of projRes.data ?? []) {
    if (p.force_completed) continue;
    for (const t of (p.tasks ?? []) as Record<string, unknown>[]) {
      if (isArchived(t.status as string)) continue;
      const date = (t.planned as string) || null;
      const due = (t.deadline as string) || null;
      if (date !== today && due !== today) continue;
      todos.push({ title: String(t.label ?? ''), priority: normPrio(t.priority), date, due, time: '' }); // 카테고리 태스크는 시간이 없다
    }
  }

  const schedules: Schedule[] = (schedRes.data ?? [])
    .filter(s => !isArchived(s.status) && !s.completed)
    .map(s => ({ title: s.title, time: s.time ?? '', date: s.date, endDate: s.end_date ?? '' }))
    // 이어지는 일정·종일 일정 먼저, 그 다음 시간순
    .sort((a, b) => (a.date === today ? a.time : '').localeCompare(b.date === today ? b.time : ''));

  return { todos: sortTodos(todos), schedules };
}

// 형식(사용자 요청): 제목 = 시간 있는 일정·할 일을 시간순으로 한 줄에(📅 는 맨 앞에 한 번만, 종일·이어지는 일정이 먼저),
// 본문 = 시간 없는 할 일(중요도순). 시간 있는 게 없으면 제목은 '오늘 할일'.
//   📅 14:00 회의  18:00 친구만나기
//   장보기 · 메일
// 보낼 수 있는 양(약 4KB)은 넉넉하다. 접힌 알림에선 뒤가 잘리지만 펼치면 다 보인다 — 사용자가 이쪽을 골랐다.
// 매시 알림의 일정은 **아직 안 지난 것만**(종일·이어지는 일정은 계속) — 지나간 회의를 다시 알릴 필요가 없다.
// 매시 알림을 보낼지는 여전히 '남은 할 일이 있는가'로만 정한다(일정만 남았으면 안 보냄).
function buildMessage(hour: number, today: string, todos: Todo[], schedules: Schedule[]) {
  const briefing = hour === BRIEFING_HOUR;
  if (briefing ? !todos.length && !schedules.length : !todos.length) return null;

  const nowHHMM = `${String(hour).padStart(2, '0')}:00`;
  const sched = briefing
    ? schedules
    : schedules.filter(s => s.date !== today || !s.time || s.time >= nowHHMM);
  const timed = [
    ...sched.map(s => ({ time: s.date === today ? s.time : '', line: scheduleLine(s, today) })),
    ...todos.filter(t => todoTime(t, today)).map(t => ({ time: t.time, line: `${t.time} ${t.title}` })),
  ].sort((a, b) => a.time.localeCompare(b.time));
  const rest = todos.filter(t => !todoTime(t, today)).map(t => t.title);

  return {
    title: timed.length ? '📅 ' + timed.map(t => t.line).join('  ') : '오늘 할일',
    body: rest.join(' · '),
    tag: 'flow-todo',
  };
}

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const now = kstNow();
  // 수동 테스트 보정: hour → 그 시각 정각, at → 그 시각(HH:MM)
  let hour = now.hour;
  let minute = now.minute;
  if (Number.isInteger(body?.hour)) { hour = body.hour; minute = 0; }
  else if (typeof body?.at === 'string' && /^\d{2}:\d{2}$/.test(body.at)) { hour = Math.floor(toMins(body.at) / 60); minute = toMins(body.at) % 60; }

  // 정각(10분 칸의 첫 칸)이고 8~22시면 매시 알림, 그 외 칸은 ⏰ 미리 알림만
  const slotStartMin = Math.floor((hour * 60 + minute) / SLOT_MINUTES) * SLOT_MINUTES;
  const hourly = minute < SLOT_MINUTES && hour >= BRIEFING_HOUR && hour <= LAST_HOUR;

  webpush.setVapidDetails(
    'mailto:noreply@todoo-9x7.pages.dev',
    Deno.env.get('VAPID_PUBLIC_KEY')!,
    Deno.env.get('VAPID_PRIVATE_KEY')!,
  );

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const { data: subs, error } = await db.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth');
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const byUser = new Map<string, typeof subs>();
  for (const s of subs ?? []) byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]);

  const result = { hour, minute, hourly, users: byUser.size, sent: 0, upcoming: 0, removed: 0, failed: 0, nothing: 0 };

  // 한 사용자의 모든 기기에 같은 알림을 보낸다. 만료된 구독(404/410)은 지운다.
  const sendAll = async (userSubs: NonNullable<typeof subs>, msg: { title: string; body: string; tag: string }, ttlSec: number) => {
    const payload = JSON.stringify({ ...msg, url: '/' });
    let sent = 0;
    for (const s of userSubs) {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          { TTL: ttlSec, urgency: 'normal' },
        );
        sent++;
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) {
          // 앱 삭제·권한 해제 등으로 만료된 구독
          await db.from('push_subscriptions').delete().eq('id', s.id);
          result.removed++;
        } else {
          console.error('[send]', code, (e as Error).message);
          result.failed++;
        }
      }
    }
    return sent;
  };

  for (const [userId, userSubs] of byUser) {
    // ① ⏰ 미리 알림 (10분마다) — 매시 알림과 tag 가 달라서 서로 덮지 않는다
    try {
      const upcoming = await loadUpcoming(db, userId, now.today, slotStartMin);
      const umsg = buildUpcomingMessage(upcoming);
      if (umsg) result.upcoming += await sendAll(userSubs, umsg, 60 * 15); // 시작 전까지만 의미 있다
    } catch (e) {
      console.error('[upcoming]', userId, e);
      result.failed += userSubs.length;
    }

    // ② 매시 정각 알림
    if (!hourly) continue;
    let msg;
    try {
      const { todos, schedules } = await loadUser(db, userId, now.today);
      msg = buildMessage(hour, now.today, todos, schedules);
    } catch (e) {
      console.error('[load]', userId, e);
      result.failed += userSubs.length;
      continue;
    }
    if (!msg) { result.nothing++; continue; }
    if (typeof body?.title === 'string') msg.title = body.title;
    if (typeof body?.text === 'string') msg.body = body.text;
    result.sent += await sendAll(userSubs, msg, 60 * 50); // 다음 알림 전까지만 유효 — 늦게 도착한 옛 알림은 버린다
  }

  return Response.json(result);
});
