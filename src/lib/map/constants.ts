// 地圖的色值與圖層名稱（#821）。頁面的主要程式會用到，所以和底圖樣式分開，車站清單才不會跟著下載。

/**
 * 地圖畫在 canvas 上，讀不到 CSS 變數，所以色值寫在這裡。
 * 前台有對應 token 的值必須和 rent.css 相同，由 base-style.test.ts 比對。
 */
export const MAP_COLORS = {
  /** --front-primary：租屋的圓圈 */
  primary: '#0f766e',
  /** --front-trust：車站 */
  station: '#08609b',
  /** --front-muted-foreground：路名、地名與周邊地點 */
  label: '#566a72',
  halo: '#ffffff',
  park: '#2f7d4f',
  land: '#f5f7f6',
  green: '#d5ebd9',
  water: '#cfe4ee',
  building: '#e9eeec',
  buildingLine: '#dde5e2',
  road: '#ffffff',
  roadLine: '#dbe2e0',
  rail: '#c3cdd0',
} as const;

/** 租屋的圓圈要畫在這一層底下，車站與地點的文字才不會被蓋住。 */
export const FIRST_SYMBOL_LAYER = 'name-minor';

/** 圖資來源，授權要求必須顯示。內容和 OpenFreeMap 圖資目錄給的相同。 */
export const MAP_CREDITS = [
  { name: 'OpenFreeMap', href: 'https://openfreemap.org' },
  { name: '© OpenMapTiles', href: 'https://www.openmaptiles.org/' },
  { name: 'OpenStreetMap', href: 'https://www.openstreetmap.org/copyright' },
] as const;
