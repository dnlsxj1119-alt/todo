-- 구글 캘린더 연동이 끊긴 동안 반영하지 못한 수정·삭제 기록 (폰·PC 같이 쓰려고 서버에 둔다)
-- Supabase 대시보드 → SQL Editor 에 붙여넣고 Run.
-- kind = 'update' 면 ref 는 items.id (그 일정을 지금 내용으로 구글에 고친다)
-- kind = 'delete' 면 ref 는 구글 이벤트 ID (앱에선 이미 지운 일정이라 ID 만 남긴다)
-- 테이블이 없으면 앱은 예전처럼 기기(localStorage)에 적는다.

create table if not exists public.google_sync_queue (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('update', 'delete')),
  ref text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, ref)
);

alter table public.google_sync_queue enable row level security;

drop policy if exists "own google sync queue select" on public.google_sync_queue;
drop policy if exists "own google sync queue insert" on public.google_sync_queue;
drop policy if exists "own google sync queue delete" on public.google_sync_queue;

create policy "own google sync queue select" on public.google_sync_queue
  for select using (auth.uid() = user_id);
create policy "own google sync queue insert" on public.google_sync_queue
  for insert with check (auth.uid() = user_id);
create policy "own google sync queue delete" on public.google_sync_queue
  for delete using (auth.uid() = user_id);
