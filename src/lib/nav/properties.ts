import type { NavRegistration } from './shared';
import { NAV_LABEL } from './labels';

export const propertiesNav = {
  admin: [{ key: 'properties', label: NAV_LABEL.properties, href: '/properties' }],
  // 屋主端上方列的「物件」（MIL-268）：屋主的組織有 property.read，物件列表在後台殼層顯示
  owner: [{ key: 'properties', label: NAV_LABEL.properties, href: '/properties' }],
} as const satisfies NavRegistration;
