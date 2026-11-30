import type { NavRegistration } from './shared';

export const propertiesNav = {
  admin: [{ key: 'properties', label: '物件', href: '/properties' }],
  // 屋主端上方列的「物件」（MIL-268）：屋主的組織有 property.read，物件列表在後台殼層顯示
  owner: [{ key: 'properties', label: '物件', href: '/properties' }],
} as const satisfies NavRegistration;
