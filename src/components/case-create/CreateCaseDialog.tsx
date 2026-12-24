'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { NEW_CASE_DESCRIPTION, NEW_CASE_TITLE, createCaseState, newCaseLabel } from '@/lib/case-create/dialog-state';
import { submitNewCase } from '@/lib/case-create/submit';
import type { NewCaseKind } from '@/lib/property-case-entry';
import CreateCaseForm, { type BlockedNotice } from './CreateCaseForm';
import { useCreateCaseData } from './use-create-case-data';

// 建立案件的對話框（#946 租賃、#947 包租與轉租、#948 委託管理與委託租賃）：資產列表的列選單與資產詳情的動作用它。
// 案件列表用官方元件的對話框（CaseCreateFormDialog.tsx，#1392）；兩者的組合規則是同一份（lib/case-create/dialog-state.ts），讀資料也是同一份（use-create-case-data.ts）。
// 這個對話框的外觀等資產頁那一批換成官方外觀時再換。
// 送出打 POST /api/contracts，案件與第一份合約草稿同一個動作建出，成功後導到新版文件頁（/contracts/<id>）。
// 包租必須有已接受的住宅包租申請：沒有申請時不列包租。轉租必須連到生效且簽完的包租案件：沒有時列出轉租並寫明原因。
// 委託管理與委託租賃必須有已接受的對應申請涵蓋這件資產：沒有時列出並寫明原因與去處。委託人、受託人與標的由申請帶入，這裡不讓使用者改。
// 資產沒有核對時，建立前就寫出原因與去處，按鈕停用；伺服端仍會再檢查，被擋下時顯示伺服端的原因。

export { NEW_CASE_TITLE, newCaseLabel };

export interface CreateCaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 資產已知。沒帶時讓使用者從自己的資產選。 */
  asset?: { id: string; title: string };
  /** 打開時先選的案件種類。沒帶是租賃。 */
  initialKind?: NewCaseKind;
  /** 打開時先選的來源申請（包租、委託管理、委託租賃）。 */
  initialRequestId?: string;
  /** 這個成員能不能建立案件。唯讀成員是 false：對話框寫出權限不足，按鈕停用（#1249）。沒給時當作可以，送出時伺服端仍會檢查。 */
  canCreate?: boolean;
  /** 已經有進行中的同種案件的租賃單位編號。預設帶入的來源跳過這些單位（#1249）。 */
  occupiedUnitIds?: { management?: readonly string[]; letting_mandate?: readonly string[] };
}

export default function CreateCaseDialog({ open, onOpenChange, asset, initialKind = 'lease', initialRequestId, canCreate, occupiedUnitIds }: CreateCaseDialogProps) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState('');
  const [kind, setKind] = useState<string>(initialKind);
  const [sourceKey, setSourceKey] = useState('');
  const [serverNotice, setServerNotice] = useState<BlockedNotice | null>(null);
  const [pending, setPending] = useState(false);

  // 每次打開都從入口指定的種類開始（在畫面更新時調整狀態，不用 effect）
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKind(initialKind);
      setSourceKey('');
    }
  }

  const targetId = asset?.id ?? selectedId;
  const { data, retryFacts, reset } = useCreateCaseData({ open, hasFixedAsset: !!asset, targetId });
  const state = createCaseState({ ...data, fixedAsset: asset, canCreate, initialRequestId, occupiedUnitIds }, { asset: selectedId, kind, source: sourceKey });

  // 關閉時清掉上一次的選擇與錯誤，下次打開是乾淨的
  const changeOpen = (next: boolean) => {
    if (!next) {
      setServerNotice(null);
      setPending(false);
      setSelectedId('');
      reset();
    }
    onOpenChange(next);
  };

  const shown = state.notice;
  const notice: BlockedNotice | null = serverNotice ?? (shown ? { message: shown.message, next: shown.next, pending: shown.pending, retry: shown.retry ? retryFacts : undefined } : null);

  const submit = async () => {
    if (!state.body || pending) return;
    setPending(true);
    setServerNotice(null);
    const result = await submitNewCase(state.body);
    if (result.ok) {
      router.push(result.href);
      return;
    }
    setPending(false);
    setServerNotice({ message: result.message, next: result.next });
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{NEW_CASE_TITLE}</DialogTitle>
          <DialogDescription>{NEW_CASE_DESCRIPTION}</DialogDescription>
        </DialogHeader>
        <CreateCaseForm
          fixedAsset={asset}
          choices={state.visibleChoices}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setServerNotice(null);
          }}
          notice={notice}
          disabled={pending}
          options={state.options}
          kind={state.kind}
          onKind={(next) => {
            setKind(next);
            setServerNotice(null);
          }}
          sources={state.sources}
          sourceKey={state.sourceKey || undefined}
          onSource={(key) => {
            setSourceKey(key);
            setServerNotice(null);
          }}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button size="sm" variant="outline">
              取消
            </Button>
          </DialogClose>
          <Button size="sm" disabled={!state.body || pending} onClick={() => void submit()}>
            {pending ? '新增中' : newCaseLabel(state.option.label)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
