import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

// 詢問（#763）：前台租屋頁的詢問，刊登者在這裡看、聯絡、從詢問擬約。
export const INQUIRIES_HREF = '/inquiries';

export const inquiriesNav = {
  admin: [{ key: 'inquiries', label: NAV_LABEL.inquiries, href: INQUIRIES_HREF }],
  // 屋主端上方列不放詢問：上方列固定五個入口（MIL-268），375px 寬不得水平捲動。屋主從後台側邊選單進入。
} as const satisfies NavRegistration;
