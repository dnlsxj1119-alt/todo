-- ✏️ 메모
--
-- 왜 새 테이블인가:
--   할일(items)에 넣으면 장보기·떠오른 생각·독서 요약까지 전부 할일 목록과 알림에 끼어든다.
--   메모는 따로 두고, 할일로 고른 메모의 줄과 날짜를 정한 줄만 items 에 할일로 만들어 연결한다(lines[].itemId).
--   기존 테이블과 그 안의 데이터는 **건드리지 않는다**.
--
-- lines: [{ "id": "줄 id", "t": "글", "c": null|true|false, "itemId": null|할일 id }]
--   c 가 null 이면 그냥 글, true/false 면 체크리스트 줄. itemId 가 있으면 완료 여부·날짜는 그 할일이 기준.
--
-- Supabase 대시보드 > SQL Editor 에 붙여넣고 실행

create table if not exists public.memos (
  id            uuid primary key,                     -- 앱에서 만든다(저장 응답을 기다리지 않고 바로 이어 쓰려고)
  user_id       uuid not null references auth.users(id) on delete cascade,

  lines         jsonb not null default '[]'::jsonb,
  category      text not null default 'none',         -- todo / book / study / later / misc / none(미분류)
  category_auto boolean not null default true,        -- false = 추천과 다르게 직접 고름(다음 추천 때 배우는 근거)
  category_why  text not null default '',             -- 추천의 근거가 된 단어
  pinned        boolean not null default false,

  review_step   int  not null default 0,              -- 다시 보기 몇 번째인지
  review_on     date,                                 -- 다시 볼 날. null = 다시 보지 않음
  reviewed_on   date,                                 -- 마지막으로 다시 본 날(하루 3개 제한을 기기끼리 맞추려고)

  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists memos_user_idx on public.memos (user_id, created_at desc);

-- RLS: 기존 테이블과 같은 규칙 (auth.uid() = user_id)
alter table public.memos enable row level security;

drop policy if exists "memos select own" on public.memos;
create policy "memos select own" on public.memos
  for select using (auth.uid() = user_id);

drop policy if exists "memos insert own" on public.memos;
create policy "memos insert own" on public.memos
  for insert with check (auth.uid() = user_id);

drop policy if exists "memos update own" on public.memos;
create policy "memos update own" on public.memos
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "memos delete own" on public.memos;
create policy "memos delete own" on public.memos
  for delete using (auth.uid() = user_id);

-- 다른 기기에서 바꾼 것이 바로 보이도록 실시간 발행에 추가 (이미 들어 있으면 넘어간다)
do $$
begin
  alter publication supabase_realtime add table public.memos;
exception when duplicate_object then null;
          when undefined_object then null;
end $$;
