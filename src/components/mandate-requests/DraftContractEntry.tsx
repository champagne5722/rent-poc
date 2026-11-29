'use client';

import { useState } from 'react';
import { Alert, Button } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  draftFailure,
  MANAGEMENT_DRAFT_LABEL,
  NETWORK_ERROR_TEXT,
  OPEN_CASE_LABEL,
  type DraftFailure,
  type ManagementEntry,
} from '@/lib/mandate-requests/practice-detail';

// 擬約入口（MIL-210 畫面段）。業者的申請詳情「下一步」的主要動作。
// 委託管理申請：一顆「擬定委託管理合約」。按下後 POST /api/contracts（case_kind: 'management'、request_id），成功導到 /contracts/{id}/edit。
// 申請已經有委託管理案件時，改顯示「前往案件」，不再顯示建立按鈕。讀不到委託人時，按鈕停用，原因寫在「下一步」下方。
// 住宅包租申請逐租賃單位一列，入口在 RequestUnitsSection（連到建約精靈）。
// 失敗時（409）：source_request_invalid 與 request_principal_unavailable 顯示伺服端的固定訊息，提供「回到申請」並重新載入申請。
// 狀態與錯誤分兩個元件：按鈕放在「下一步」的動作區，錯誤放在動作區下方，兩者共用 useManagementDraft。

export interface ManagementDraft {
  busy: boolean;
  failure: DraftFailure | null;
  create: () => Promise<void>;
}

/** 委託管理申請的擬約：POST /api/contracts，成功導到合約編輯頁。 */
export function useManagementDraft(requestId: string): ManagementDraft {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DraftFailure | null>(null);

  const create = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch('/api/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ case_kind: 'management', request_id: requestId }),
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
      <Link href={`/cases/${entry.caseId}`}>
        <Button type="primary">{OPEN_CASE_LABEL}</Button>
      </Link>
    );
  }
  if (entry.state === 'ready' || entry.state === 'principal_unavailable') {
    // principal_unavailable：讀不到委託人，按鈕停用，原因在「下一步」下方
    return (
      <Button type="primary" loading={draft.busy} disabled={entry.state !== 'ready'} onClick={() => void draft.create()}>
        {MANAGEMENT_DRAFT_LABEL}
      </Button>
    );
  }
  return null;
}

/** 擬約失敗的訊息，放在「下一步」的動作區下方。 */
export function DraftFailureAlert({ failure }: { failure: DraftFailure | null }) {
  if (!failure) return null;
  return (
    <Alert
      type="error"
      showIcon
      title={failure.message}
      role="alert"
      action={
        failure.next && (
          <Link href={failure.next.href}>
            <Button size="small">{failure.next.label}</Button>
          </Link>
        )
      }
    />
  );
}
