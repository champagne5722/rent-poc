// 設計系統展示站的尺寸主題（#1132）：linear 是現行的 Linear 量測值，reui 是 ReUI 預設的尺寸（顏色兩邊相同）。
// 只影響展示站的舊版頁（代號、元件頁、三種版型示範）：頁面讀網址參數 theme，沒有時讀 cookie，再沒有是 linear。
// 其他後台頁面不讀這個值，外觀不變。

import { DS_THEME_COOKIE, DS_THEME_PARAM, dsThemeHref, type DsTheme } from '@/components/reui/templates/theme';

export { DS_THEME_COOKIE, DS_THEME_PARAM, dsThemeHref, type DsTheme };

const isTheme = (value: unknown): value is DsTheme => value === 'linear' || value === 'reui';

/** 應用組合的兩頁：打開就是現行的官方外觀，網址明寫 theme=linear 時才是舊版。不看 cookie，以前切過舊版的瀏覽器也看到現行的。 */
export const compositionTheme = (param: string | string[] | undefined): DsTheme => (param === 'linear' ? 'linear' : 'reui');

/** 網址參數優先，其次是 cookie；不認得的值（含重複的參數）當成 linear。 */
export function resolveDsTheme(param: string | string[] | undefined, cookie: string | undefined): DsTheme {
  if (param !== undefined) return isTheme(param) ? param : 'linear';
  return isTheme(cookie) ? cookie : 'linear';
}
