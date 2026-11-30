import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

export const contractsNav = {
  admin: [{ key: 'contracts', label: NAV_LABEL.contracts, href: '/contracts' }],
} as const satisfies NavRegistration;
