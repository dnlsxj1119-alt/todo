-- 🎂 생일 (매년 되풀이되는 날)
--
-- 왜 새 테이블인가:
--   생일은 '해마다 같은 날'이라 items(날짜 하나짜리 행)에 넣으면 해마다 행을 새로 만들어야 하고,
--   목록·완료·구글 동기화 같은 할일용 동작에 전부 끼어든다. 월/일만 적어 두고 화면에서 해마다 계산한다.
--   기존 테이블과 그 안의 데이터는 **건드리지 않는다**.
--
-- 음력:
--   lunar = true 면 month/day 는 음력 월/일. 해마다 양력 날짜가 달라지므로 앱이 그 해의 양력 날짜로 바꿔 그린다.
--
-- Supabase 대시보드 > SQL Editor 에 붙여넣고 실행

create table if not exists public.birthdays (
  id          bigserial primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,

  name        text not null,
  month       int  not null check (month between 1 and 12),
  day         int  not null check (day between 1 and 31),
  lunar       boolean not null default false,     -- true = 음력 월/일

  created_at  timestamptz not null default now()
);

create index if not exists birthdays_user_idx on public.birthdays (user_id, month, day);

-- RLS: 기존 테이블과 같은 규칙 (auth.uid() = user_id)
alter table public.birthdays enable row level security;

drop policy if exists "birthdays select own" on public.birthdays;
create policy "birthdays select own" on public.birthdays
  for select using (auth.uid() = user_id);

drop policy if exists "birthdays insert own" on public.birthdays;
create policy "birthdays insert own" on public.birthdays
  for insert with check (auth.uid() = user_id);

drop policy if exists "birthdays update own" on public.birthdays;
create policy "birthdays update own" on public.birthdays
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "birthdays delete own" on public.birthdays;
create policy "birthdays delete own" on public.birthdays
  for delete using (auth.uid() = user_id);

-- 다른 기기에서 바꾼 것이 바로 보이도록 실시간 발행에 추가 (이미 들어 있으면 넘어간다)
do $$
begin
  alter publication supabase_realtime add table public.birthdays;
exception when duplicate_object then null;
          when undefined_object then null;
end $$;
