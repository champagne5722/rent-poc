// 網址記住目前位置：#/features?view=board&state=part&open=F06-C03。換頁與打開詳情留在瀏覽紀錄，返回鍵可用；打字與切換篩選不留。
import { useSyncExternalStore } from 'react';
import type { ScopeKey } from './data';

export type ViewKey = 'overview' | 'product' | 'features' | 'time' | 'decisions';
export const VIEWS: { key: ViewKey; label: string }[] = [
  { key: 'overview', label: '總覽' }, { key: 'product', label: '產品' }, { key: 'features', label: '功能' }, { key: 'time', label: '時間' }, { key: 'decisions', label: '你說過的事' },
];

export function parse(hash: string) {
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  const view = VIEWS.find((v) => v.key === path)?.key ?? 'overview';
  return { view, params: new URLSearchParams(query) };
}

const subscribe = (fn: () => void) => { window.addEventListener('hashchange', fn); window.addEventListener('popstate', fn); return () => { window.removeEventListener('hashchange', fn); window.removeEventListener('popstate', fn); }; };
const snapshot = () => window.location.hash;

export function useRoute() {
  const hash = useSyncExternalStore(subscribe, snapshot);
  return parse(hash);
}

function write(view: ViewKey, params: URLSearchParams, replace: boolean) {
  const q = params.toString();
  const next = `#/${view}${q ? `?${q}` : ''}`;
  if (next === window.location.hash) return;
  if (replace) window.history.replaceState(null, '', next); else window.history.pushState(null, '', next);
  window.dispatchEvent(new Event('hashchange'));
}

/** 換頁時看的範圍跟著走，其他篩選不跟。 */
export function go(view: ViewKey, params: Record<string, string> = {}) {
  const scope = parse(window.location.hash).params.get('scope');
  write(view, new URLSearchParams({ ...(scope ? { scope } : {}), ...params }), false);
}
export const scopeOf = (params: URLSearchParams): ScopeKey => (['others', 'later'].includes(params.get('scope') ?? '') ? (params.get('scope') as ScopeKey) : 'owner');

/** 改目前這一頁的參數；空字串代表拿掉。 */
export function setParams(changes: Record<string, string>, { replace = true } = {}) {
  const { view, params } = parse(window.location.hash);
  for (const [k, v] of Object.entries(changes)) if (v) params.set(k, v); else params.delete(k);
  write(view, params, replace);
}
export const openItem = (id: string, replace = false) => setParams({ open: id }, { replace });
