import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

// 設計系統（設計系統 v2）：後台實際使用的顏色、字級、尺寸與元件，並調整品牌色。
// 只有平台營運者看得到入口，在側邊選單的「設定」。入口不取代頁面的守門：頁面與 API 另外檢查身分。
export const DESIGN_SYSTEM_HREF = '/settings/design-system';

export const designSystemNav = {
  identity: [{ key: 'design-system', label: NAV_LABEL.designSystem, href: DESIGN_SYSTEM_HREF, identity: 'operator' }],
} as const satisfies NavRegistration;
