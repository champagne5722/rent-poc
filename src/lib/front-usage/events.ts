// 前台的匿名使用紀錄（#824）：瀏覽器與伺服端共用的事件定義。不碰資料庫與 DOM。

/** 看找租屋頁、操作地圖、點進租屋頁、送出詢問。 */
export type FrontEvent = 'search_view' | 'map_use' | 'listing_open' | 'inquiry_sent';
/** 從列表或地圖點進租屋頁。 */
export type OpenSource = 'list' | 'map';

export interface UsageInput {
  event: FrontEvent;
  source: OpenSource | null;
  visit: string;
}

const EVENTS: readonly string[] = ['search_view', 'map_use', 'listing_open', 'inquiry_sent'] satisfies FrontEvent[];
const SOURCES: readonly string[] = ['list', 'map'] satisfies OpenSource[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 檢查瀏覽器送來的事件。多帶的欄位不讀。發布的結果只能由伺服端記，這裡不收。不合格時回 null。 */
export function parseUsage(body: unknown): UsageInput | null {
  if (typeof body !== 'object' || body === null) return null;
  const { event, source = null, visit } = body as Record<string, unknown>;
  if (typeof event !== 'string' || !EVENTS.includes(event)) return null;
  if (typeof visit !== 'string' || !UUID.test(visit)) return null;
  const needsSource = event === 'listing_open';
  if (needsSource ? typeof source !== 'string' || !SOURCES.includes(source) : source !== null) return null;
  return { event: event as FrontEvent, source: source as OpenSource | null, visit };
}
