import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

// 設計樣式頁：呈現 DESIGN.md 目前的 token 與元件樣式，供調整佈局與字級時對照。
// 內部展示頁不進選單（#249），網址保留。登記成 hidden，頂部列才有它的名稱。
export const designNav = {
  hidden: [{ key: 'design', label: NAV_LABEL.design, href: '/design' }],
} as const satisfies NavRegistration;
