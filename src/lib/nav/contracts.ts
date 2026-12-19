import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

export const contractsNav = {
  // 合約不是獨立模組，從案件進去（ADR-0113 決議 8）。/contracts 導到案件列表，文件頁與附件頁在 /contracts/[id] 底下（#955），所以保留這個項目讓這些頁面高亮「案件」
  hidden: [{ key: 'contracts', label: NAV_LABEL.contracts, href: '/contracts' }],
} as const satisfies NavRegistration;
