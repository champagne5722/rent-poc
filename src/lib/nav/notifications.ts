import type { NavRegistration } from './shared';

export const notificationsNav = {
  admin: [
    // 通知（MIL-120）：站內通知清單，選單項帶未讀數
    { key: 'notifications', label: '通知', href: '/notifications' },
  ],
  // 屋主端上方列的「通知」（MIL-268）：notification.read 所有角色都有
  owner: [{ key: 'notifications', label: '通知', href: '/notifications' }],
} as const satisfies NavRegistration;
