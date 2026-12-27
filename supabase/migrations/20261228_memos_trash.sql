-- ✏️ 메모 휴지통
--
-- memos 에 지운 시각 칸 하나만 더한다. 기존 메모와 다른 테이블은 **건드리지 않는다**.
--   null = 보통 메모, 값이 있으면 휴지통에 있는 메모. 30일이 지난 것은 앱을 열 때 앱이 완전히 지운다.
--
-- Supabase 대시보드 > SQL Editor 에 붙여넣고 실행

alter table public.memos add column if not exists deleted_at timestamptz;
