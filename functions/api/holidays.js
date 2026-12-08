// GET /api/holidays?year=2026 → { year, holidays: [{ date: '2026-01-01', name: '1월1일' }, ...] }
//
// 한국천문연구원 특일정보(공공데이터포털) 공휴일 목록을 앱으로 중계한다.
// 브라우저에서 공공데이터포털을 바로 부르면 CORS 로 막히고 인증키도 드러나서 여기서 대신 부른다.
// 인증키: Cloudflare Pages > 설정 > 환경 변수 에 HOLIDAY_API_KEY (공공데이터포털의 'Decoding' 키)
//
// 앱 쪽(src/utils/holidays.js)은 이게 실패하거나 빈 목록이면 자체 계산값으로 그린다.

const API = 'https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo';
const CACHE_SECONDS = 12 * 60 * 60; // 공휴일은 자주 안 바뀐다 (임시공휴일 발표는 반나절 안에 반영)

const json = (body, status = 200, cacheSeconds = 0) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
  },
});

export async function onRequestGet({ request, env, waitUntil }) {
  const year = Number(new URL(request.url).searchParams.get('year'));
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return json({ error: 'bad year' }, 400);
  const rawKey = env.HOLIDAY_API_KEY;
  if (!rawKey) return json({ error: 'HOLIDAY_API_KEY 없음' }, 503);

  const cache = caches.default;
  const cacheKey = new Request(`https://holiday-cache.internal/${year}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  // 'Encoding' 키(이미 %인코딩됨)를 넣어도 두 번 인코딩되지 않게
  const key = rawKey.includes('%') ? rawKey : encodeURIComponent(rawKey);
  const url = `${API}?serviceKey=${key}&solYear=${year}&numOfRows=100&_type=json`;

  let data;
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    const text = await res.text();
    data = JSON.parse(text); // 키가 틀리면 XML 오류가 와서 여기서 실패한다
  } catch (e) {
    return json({ error: '공공데이터포털 응답 오류', detail: String(e).slice(0, 200) }, 502);
  }

  const code = data?.response?.header?.resultCode;
  if (code !== '00') return json({ error: '공공데이터포털 오류', code, msg: data?.response?.header?.resultMsg }, 502);

  // 항목이 하나면 배열이 아니라 객체, 없으면 빈 문자열로 온다
  let items = data?.response?.body?.items?.item ?? [];
  if (!Array.isArray(items)) items = items ? [items] : [];

  const holidays = items
    .filter(it => it.isHoliday === 'Y')
    .map(it => {
      const d = String(it.locdate);
      return { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, name: String(it.dateName ?? '').trim() };
    })
    .filter(h => /^\d{4}-\d{2}-\d{2}$/.test(h.date) && h.date.startsWith(`${year}-`));

  const out = json({ year, holidays }, 200, CACHE_SECONDS);
  // 아직 발표 전인 먼 해는 빈 목록 — 캐시하지 않아 발표되면 바로 받는다
  if (holidays.length) waitUntil(cache.put(cacheKey, out.clone()));
  return out;
}
