import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { buildHolidayMap, ensureHolidayYears, subscribeHolidays, holidayVersion } from '../utils/holidays';

// 화면에 걸친 해들의 '날짜 → 공휴일 이름들' 표. 천문연구원 데이터가 도착하면 다시 그린다.
export function useHolidayMap(years) {
  const key = [...new Set(years)].sort().join(',');
  const version = useSyncExternalStore(subscribeHolidays, holidayVersion, holidayVersion);
  useEffect(() => { ensureHolidayYears(key.split(',').map(Number)); }, [key]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- version 이 바뀌면 받은 데이터로 다시 만든다
  return useMemo(() => buildHolidayMap(key.split(',').map(Number)), [key, version]);
}
