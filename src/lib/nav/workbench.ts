import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

export const workbenchNav = {
  admin: [
    // 工作台是登入後的預設落地頁，/ 直接渲染工作台（規格 §5）
    { key: 'workbench', label: NAV_LABEL.workbench, href: '/' },
  ],
} as const satisfies NavRegistration;
