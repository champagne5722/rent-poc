'use client';

// 殼層共用的資料：身分清單與切換（MIL-106）、登入者名稱、通知未讀數（MIL-120）、登出（MIL-103）。
// 後台的 shadcn 側欄（AdminSidebar）與屋主端的 antd 殼層（IdentitySwitcher、LogoutButton）共用這裡的邏輯，畫面各自組。

import { useEffect, useState } from 'react';
import { NOTIFICATIONS_CHANGED_EVENT } from '@/lib/notifications/client-events';

export interface IdentityItem {
  kind: 'owner' | 'practice' | 'party' | 'operator';
  label: string;
  orgId?: string;
}

export interface IdentityList {
  current: IdentityItem | null;
  options: IdentityItem[];
}

export const IDENTITY_KIND_LABEL: Record<IdentityItem['kind'], string> = {
  owner: '屋主',
  practice: '經理人',
  party: '承租人',
  operator: '平台',
};

export const sameIdentity = (a: IdentityItem, b: IdentityItem | null) => b !== null && a.kind === b.kind && a.orgId === b.orgId;

/** 選單上的身分名稱：組織身分後面帶種類，承租人與平台直接用名稱。 */
export const identityOptionLabel = (item: IdentityItem) =>
  item.kind === 'operator' || item.kind === 'party' ? item.label : `${item.label}（${IDENTITY_KIND_LABEL[item.kind]}）`;

/** 帳號有的身分。讀不到（沒登入、網路錯誤）時是 null，畫面不顯示切換器。 */
export function useIdentities() {
  const [list, setList] = useState<IdentityList | null>(null);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/auth/identities');
        if (!response.ok) return;
        const body = (await response.json()) as { data?: IdentityList };
        if (!cancelled && body.data) setList(body.data);
      } catch {
        // 切換器只是輔助入口，抓不到就不顯示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 選擇存在 session：成功後整頁導向該身分的落地頁，殼層與資料都依新身分重新載入。失敗時保持原頁
  async function choose(item: IdentityItem) {
    if (switching || sameIdentity(item, list?.current ?? null)) return;
    setSwitching(true);
    try {
      const response = await fetch('/api/auth/identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: item.kind === 'owner' || item.kind === 'practice' ? 'org' : item.kind, orgId: item.orgId }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { data?: { redirectTo?: string } };
      window.location.assign(body.data?.redirectTo ?? '/');
    } catch {
      setSwitching(false);
    }
  }

  return { list, switching, choose };
}

/** 登入者的名稱與組織。knownName 有值時（屋主端已在 server 端讀到）不另外讀。 */
export function useAccountName(knownName?: string): { name: string | null; displayName: string | null; orgName: string | null } {
  const [fetched, setFetched] = useState<{ displayName: string; orgName: string | null } | null>(null);
  useEffect(() => {
    if (knownName !== undefined) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/auth/me');
        if (!response.ok) return;
        const body = (await response.json()) as { data?: { displayName?: string; orgName?: string | null } };
        const { displayName, orgName } = body.data ?? {};
        if (!cancelled && displayName) setFetched({ displayName, orgName: orgName ?? null });
      } catch {
        // 名稱只是輔助資訊，抓不到就不顯示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [knownName]);
  if (knownName !== undefined) return { name: knownName, displayName: knownName, orgName: null };
  if (!fetched) return { name: null, displayName: null, orgName: null };
  return {
    name: fetched.orgName ? `${fetched.displayName}（${fetched.orgName}）` : fetched.displayName,
    displayName: fetched.displayName,
    orgName: fetched.orgName,
  };
}

/** 通知未讀數：換頁時重新讀，通知頁標已讀後靠事件通知殼層更新。讀不到就是 0，不顯示徽章。 */
export function useUnreadCount(pathname: string): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch('/api/notifications/unread-count')
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { data?: { unread?: number } } | null) => {
          if (!cancelled) setUnread(body?.data?.unread ?? 0);
        })
        .catch(() => undefined);
    const reload = () => void load();
    reload();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
    return () => {
      cancelled = true;
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
    };
  }, [pathname]);
  return unread;
}

/** 登出：刪除 session 後整頁導向登入頁。失敗時回傳 false，呼叫端讓按鈕恢復可按。 */
export async function logout(): Promise<boolean> {
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error(String(response.status));
    window.location.assign('/login');
    return true;
  } catch {
    return false;
  }
}
