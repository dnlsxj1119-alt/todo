import { useSyncExternalStore } from 'react';

// 다른 기기에서 바꾼 내용은 실시간 구독으로 들어오지만, 노트북이 잠들었거나 폰에서 앱이
// 백그라운드로 가 있던 동안의 변경은 소켓이 끊겨서 그대로 놓친다 → 껐다 켜야만 보였다.
// 그래서 화면으로 돌아오거나(탭 전환·창 포커스) 인터넷이 다시 붙을 때 숫자를 올리고,
// 각 데이터 훅이 이 숫자를 useEffect 의존성에 넣어 서버에서 다시 읽어 온다.
// (react-query 의 refetchOnWindowFocus / refetchOnReconnect 와 같은 역할)

const MIN_GAP_MS = 10_000; // 창 포커스+탭 전환이 한 번에 겹쳐 오거나, 창을 오가며 잦게 오는 것 묶기

let tick = 0;
let lastBumpAt = Date.now(); // 첫 로드 직후엔 바로 다시 읽을 필요 없다
const listeners = new Set();

function bump(force) {
  const now = Date.now();
  if (!force && now - lastBumpAt < MIN_GAP_MS) return;
  lastBumpAt = now;
  tick += 1;
  listeners.forEach(l => l());
}

const onVisible = () => { if (document.visibilityState === 'visible') bump(false); };
const onFocus = () => bump(false);
const onOnline = () => bump(true); // 오프라인 동안 놓친 건 무조건 다시 읽는다

function subscribe(listener) {
  if (listeners.size === 0) {
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    }
  };
}

const getSnapshot = () => tick;

export function useResyncTick() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
