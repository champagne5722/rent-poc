'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { assetChoices, submitNewCase, type AssetChoice } from '@/lib/case-create/submit';
import CreateCaseForm, { type BlockedNotice } from './CreateCaseForm';

// 建立租賃案件的對話框（#946）。三個入口共用：資產列表的列選單、資產詳情的動作、案件列表頁首。
// 送出打 POST /api/contracts，案件與第一份合約草稿同一個動作建出，成功後導到新版文件頁（/contracts/<id>）。
// 資產沒有核對時，建立前就寫出原因與去處，按鈕停用；伺服端仍會再檢查，被擋下時顯示伺服端的原因。

export const CREATE_LEASE_LABEL = '建立租賃案件';

export interface CreateCaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 資產已知。沒帶時讓使用者從自己的資產選。 */
  asset?: { id: string; title: string };
}

export default function CreateCaseDialog({ open, onOpenChange, asset }: CreateCaseDialogProps) {
  const router = useRouter();
  const [choices, setChoices] = useState<AssetChoice[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [serverNotice, setServerNotice] = useState<BlockedNotice | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!open || asset || choices !== null) return;
    let cancelled = false;
    fetch('/api/properties?group=object')
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { data?: { id: string; address: string; verification_status: string }[]; error?: string };
        if (cancelled) return;
        if (!res.ok || !body.data) setLoadError(body.error ?? '載入資產失敗，請關閉後再試一次');
        else setChoices(assetChoices(body.data));
      })
      .catch(() => {
        if (!cancelled) setLoadError('網路連線失敗，請檢查連線後再試');
      });
    return () => {
      cancelled = true;
    };
  }, [open, asset, choices]);

  // 關閉時清掉上一次的選擇與錯誤，下次打開是乾淨的
  const changeOpen = (next: boolean) => {
    if (!next) {
      setServerNotice(null);
      setLoadError(null);
      setPending(false);
      setSelectedId('');
    }
    onOpenChange(next);
  };

  const targetId = asset?.id ?? selectedId;
  const known = useMemo(() => choices?.find((c) => c.id === selectedId)?.blocked ?? null, [choices, selectedId]);
  const notice: BlockedNotice | null = serverNotice ?? (loadError ? { message: loadError } : known);

  const submit = async () => {
    if (!targetId || pending) return;
    setPending(true);
    setServerNotice(null);
    const result = await submitNewCase({ propertyId: targetId, kind: 'lease' });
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
          <DialogTitle>{CREATE_LEASE_LABEL}</DialogTitle>
          <DialogDescription>建立後進入合約草稿，在草稿填寫內容。</DialogDescription>
        </DialogHeader>
        <CreateCaseForm
          fixedAsset={asset}
          choices={choices}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setServerNotice(null);
          }}
          notice={notice}
          disabled={pending}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button size="sm" variant="outline">
              取消
            </Button>
          </DialogClose>
          <Button size="sm" disabled={!targetId || pending || (!asset && known !== null)} onClick={() => void submit()}>
            {pending ? '建立中' : CREATE_LEASE_LABEL}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
