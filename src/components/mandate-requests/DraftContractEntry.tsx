'use client';

import { useState } from 'react';
import { Button } from 'antd';
import { useRouter } from 'next/navigation';
import {
  DRAFT_ENTRY_AVAILABLE,
  draftFailure,
  MANAGEMENT_DRAFT_LABEL,
  NETWORK_ERROR_TEXT,
  OPEN_CASE_LABEL,
  type DraftFailure,
  type ManagementEntry,
} from '@/lib/mandate-requests/practice-detail';
import type { NoticeItem } from '@/components/ContractNotice';

// 擬約入口（MIL-210 畫面段）。業者的申請詳情「下一步」的主要動作。
// 委託管理申請：一顆「擬定委託管理合約」。按下後 POST /api/contracts（case_kind: 'management'、request_id），成功導到 /contracts/{id}/edit。
// 新版還沒有建立入口，入口先隱藏（DRAFT_ENTRY_AVAILABLE，#903；#946 到 #948 接回）。
// 申請已經有委託管理案件時，改顯示「前往案件」，不再顯示建立按鈕。讀不到委託人時，按鈕停用，原因寫在「下一步」下方。
// 住宅包租申請逐租賃單位一列，入口在 RequestUnitsSection（連到建約精靈）。
// 失敗時（409）：source_request_invalid 與 request_principal_unavailable 顯示伺服端的固定訊息，提供「回到申請」並重新載入申請。
// 狀態與錯誤分開：按鈕放在「下一步」的動作區，錯誤放在動作區下方，兩者共用 useManagementDraft。
// 錯誤與「擬約停用的原因」都放在「下一步」內，由 draftNoticeItems 組成項目，交給 ContractNotice 合併成一個提示框（#275）。

export interface ManagementDraft {
  busy: boolean;
  failure: DraftFailure | null;
  create: (kind?: 'management' | 'letting_mandate', rentalUnitId?: string) => Promise<void>;
}

/** 委託管理與委託租賃申請的擬約：POST /api/contracts，成功導到合約編輯頁。 */
export function useManagementDraft(requestId: string, initialFailure: DraftFailure | null = null): ManagementDraft {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DraftFailure | null>(initialFailure);

  const create = async (kind: 'management' | 'letting_mandate' = 'management', rentalUnitId?: string) => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch('/api/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ case_kind: kind, request_id: requestId, ...(rentalUnitId ? { rental_unit_id: rentalUnitId } : {}) }),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { id?: string }; error?: string; code?: string };
      if (res.ok && json.data?.id) {
        router.push(`/contracts/${json.data.id}/edit`);
        return;
      }
      const next = draftFailure(json.code, json.error, requestId);
      setFailure(next);
      // 申請的狀態可能已改變（失效、屋主改了告知），重新載入
      if (next.reloads) router.refresh();
    } catch (error) {
      console.error('擬約失敗', error);
      setFailure({ message: NETWORK_ERROR_TEXT, reloads: false, next: null });
    } finally {
      setBusy(false);
    }
  };

  return { busy, failure, create };
}

/** 「下一步」動作區的擬約按鈕。沒有入口時什麼都不畫。 */
export function ManagementDraftButton({ entry, draft }: { entry: ManagementEntry; draft: ManagementDraft }) {
  if (entry.caseId) {
    return (
      <Button type="primary" href={`/cases/${entry.caseId}`}>
        {OPEN_CASE_LABEL}
      </Button>
    );
  }
  if (DRAFT_ENTRY_AVAILABLE && (entry.state === 'ready' || entry.state === 'principal_unavailable')) {
    // principal_unavailable：讀不到委託人，按鈕停用，原因在「下一步」下方
    return (
      <Button type="primary" loading={draft.busy} disabled={entry.state !== 'ready'} onClick={() => void draft.create()}>
        {MANAGEMENT_DRAFT_LABEL}
      </Button>
    );
  }
  return null;
}

/**
 * 「下一步」下方的提示框項目：擬約停用的原因（reason，沒有時傳 null）與擬約失敗。
 * 兩項只有標題，沒有內文。失敗帶下一步連結時，連結是那一項的動作。
 */
export function draftNoticeItems(reason: string | null, failure: DraftFailure | null): NoticeItem[] {
  const items: NoticeItem[] = [];
  if (reason) items.push({ key: 'draft-reason', type: 'warning', title: reason, body: null });
  if (failure) {
    items.push({
      key: 'draft-failure',
      type: 'error',
      title: failure.message,
      body: null,
      action: failure.next && (
        <Button size="small" href={failure.next.href}>
          {failure.next.label}
        </Button>
      ),
    });
  }
  return items;
}
