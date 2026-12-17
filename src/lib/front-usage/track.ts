// 瀏覽器端送出匿名使用紀錄（#824）。只在 client component 的 effect 或事件裡呼叫。
// 任何一步失敗都不影響畫面：瀏覽器擋下 sessionStorage 或網路斷線時，這一筆就不記。
import type { FrontEvent, OpenSource } from './events';
import { countOnce, currentVisit, type Visit } from './visit';

const VISIT_KEY = 'rent-visit';
const CLICK_KEY = 'rent-open-from';
const TOUCH_EVERY_MS = 60_000;

function read(): Visit {
  return currentVisit(sessionStorage.getItem(VISIT_KEY), Date.now(), () => crypto.randomUUID());
}
const write = (visit: Visit) => sessionStorage.setItem(VISIT_KEY, JSON.stringify(visit));

function send(visit: Visit, event: FrontEvent, source: OpenSource | null = null): void {
  void fetch('/api/rent/usage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, source, visit: visit.id }),
    keepalive: true,
    credentials: 'same-origin',
  }).catch(() => undefined);
}

function quietly(run: () => void): void {
  try {
    run();
  } catch {
    // sessionStorage 或 crypto 不能用。不記
  }
}

/** 頁面真的顯示給人看之後才執行。瀏覽器預先載入的頁面（prerender）要等到打開。 */
export function whenShown(run: () => void): void {
  if ((document as Document & { prerendering?: boolean }).prerendering) document.addEventListener('prerenderingchange', run, { once: true });
  else run();
}

export const trackSearchView = (): void =>
  quietly(() => {
    const visit = read();
    write(visit);
    send(visit, 'search_view');
  });

export const trackMapUse = (): void =>
  quietly(() => {
    const visit = read();
    write(visit);
    send(visit, 'map_use');
  });

/** 按了租屋的連結。先記下來源，等租屋頁真的打開才送出。 */
export const rememberOpen = (listingId: string, source: OpenSource): void => quietly(() => sessionStorage.setItem(CLICK_KEY, JSON.stringify([listingId, source])));

/** 租屋頁打開了。只算從列表或地圖點進來的，同一間重開只算一次。 */
export const trackListingOpen = (listingId: string): void =>
  quietly(() => {
    const [clicked, source] = JSON.parse(sessionStorage.getItem(CLICK_KEY) ?? '[]') as [string?, OpenSource?];
    sessionStorage.removeItem(CLICK_KEY);
    if (clicked !== listingId || !source) return;
    const { first, visit } = countOnce(read(), 'opened', listingId);
    write(visit);
    if (first) send(visit, 'listing_open', source);
  });

export const trackInquirySent = (listingId: string): void =>
  quietly(() => {
    const { first, visit } = countOnce(read(), 'inquired', listingId);
    write(visit);
    if (first) send(visit, 'inquiry_sent');
  });

let touched = 0;
/** 有動作就延長這次造訪。一分鐘最多寫一次。 */
export const touchVisit = (): void =>
  quietly(() => {
    if (Date.now() - touched < TOUCH_EVERY_MS) return;
    touched = Date.now();
    write(read());
  });
