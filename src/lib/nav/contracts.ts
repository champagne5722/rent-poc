import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

export const contractsNav = {
  // 合約不是獨立模組，從案件進去（ADR-0113 決議 8）。列表頁仍在，從「我的待辦」的「全部合約」進得去
  hidden: [{ key: 'contracts', label: NAV_LABEL.contracts, href: '/contracts' }],
} as const satisfies NavRegistration;
