import type { NavRegistration } from './shared';

export const casesNav = {
  admin: [
    // 案件（MIL-115）：建約先建案件，清單列出全部案件與狀態
    { key: 'cases', label: '案件', href: '/cases' },
  ],
  // 屋主端上方列的「案件」（MIL-268）：屋主的組織有 case.list，案件列表在後台殼層顯示。屋主端另有唯讀的 /owner/cases/[id]
  owner: [{ key: 'cases', label: '案件', href: '/cases' }],
} as const satisfies NavRegistration;
