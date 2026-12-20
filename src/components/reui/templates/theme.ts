// 設計系統展示站的尺寸主題（#1132 試做）的名稱與網址寫法。版型只能匯入同目錄與基礎元件（G4），所以這份放在這裡，
// src/lib/design-system/ds-theme.ts 從這裡轉出去，頁面與測試用那一份。
// linear 是現行的 Linear 量測值，reui 是 ReUI 預設的尺寸；顏色兩邊相同。

export type DsTheme = 'linear' | 'reui';

export const DS_THEME_PARAM = 'theme';
export const DS_THEME_COOKIE = 'ds-theme';

/** 換主題後的網址：其他參數原樣保留。 */
export function dsThemeHref(pathname: string, params: URLSearchParams, theme: DsTheme): string {
  const next = new URLSearchParams(params);
  next.set(DS_THEME_PARAM, theme);
  return `${pathname}?${next.toString()}`;
}
