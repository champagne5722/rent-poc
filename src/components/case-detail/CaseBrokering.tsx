'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { errorProps } from '@/components/field-error';
import { documentStatusText } from '@/components/case-documents/document-labels';
import type { CaseDetailBrokering, CaseDetailBrokeringTask } from '@/lib/case-detail/view';
import { assignBroker, uploadDisclosure } from './brokering-api';
import { UploadDisclosureForm } from './UploadDisclosureForm';

// 經紀業者的委託租賃案件頁：仲介成交的租約（#1048，ADR-0106 決議 7、8，ADR-0112 決議 6，docs/data-model.md 4.4）。
// 兩件事：指派自家的經紀人、上傳不動產說明書。每件事只有一個欄位，不到 5 個，所以用對話框（Modal），沒有拆成獨立頁。舊面板是就地選人、就地選檔；新版改成按鈕開對話框、再送出，多一步確認，這是票指定的容器規則（5 個欄位以下用 Modal）。
// 不顯示承租人、租金與出租人那一邊的資料。能不能操作由載入時判斷（canEdit），真正的檢查在 API。
// 兩顆按鈕都是 outline：這一頁的主要按鈕歸「下一步」區，區塊內的操作不搶它。
// 內容未完成（沒選人、沒選檔、檔案不合格）時送出鈕停用；失敗時原因寫在欄位旁。

const ASSIGN_ERROR_ID = 'broker-assign-error';

export function AssignBrokerForm({
  candidates,
  current,
  busy,
  error,
  onSubmit,
  onCancel,
  onEdit,
}: {
  candidates: CaseDetailBrokering['candidates'];
  current: string | null;
  busy: boolean;
  error: string | null;
  onSubmit: (employmentId: string) => void;
  onCancel: () => void;
  onEdit: () => void;
}) {
  const [selected, setSelected] = useState(current ?? '');
  const none = candidates.length === 0;
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (selected) onSubmit(selected);
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="broker-select">簽章的經紀人</Label>
        <NativeSelect
          id="broker-select"
          name="employment_id"
          className="w-full"
          value={selected}
          disabled={busy || none}
          required
          {...errorProps(error !== null, ASSIGN_ERROR_ID)}
          onChange={(e) => {
            setSelected(e.target.value);
            onEdit();
          }}
        >
          <NativeSelectOption value="">請選自家的經紀人</NativeSelectOption>
          {candidates.map((c) => (
            <NativeSelectOption key={c.employmentId} value={c.employmentId}>
              {c.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {none && <p className="text-sm text-muted-foreground">目前沒有可簽章的經紀人，請先到執業主體頁完成人員的核對。</p>}
      </div>
      {error && (
        <p id={ASSIGN_ERROR_ID} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" disabled={busy || !selected} aria-busy={busy}>
          {busy ? '指派中…' : '指派'}
        </Button>
      </DialogFooter>
    </form>
  );
}

type Active = { kind: 'assign' | 'upload'; task: CaseDetailBrokeringTask } | null;

export default function CaseBrokering({ caseId, brokering }: { caseId: string; brokering: CaseDetailBrokering }) {
  const router = useRouter();
  const [active, setActive] = useState<Active>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [, startRefresh] = useTransition();

  const close = () => {
    setActive(null);
    setError(null);
  };
  const run = async (action: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(result.message);
    setActive(null);
    startRefresh(() => router.refresh());
  };

  return (
    <section aria-label="仲介成交的租賃案件">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">仲介成交的租賃案件</h2>
        <span className="text-muted-foreground tabular-nums">{brokering.tasks.length}</span>
      </div>
      <ul className="border-t">
        {brokering.tasks.map((t) => {
          const editable = brokering.canEdit && t.draft;
          const locked = t.disclosureStatus === 'signing' || t.disclosureStatus === 'completed';
          return (
            <li key={t.leaseCaseId} className="flex flex-col gap-2 border-b px-1 py-3 text-sm">
              <p className="font-medium">租賃案件 {t.label}</p>
              <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="w-28 shrink-0 text-muted-foreground">簽章的經紀人</span>
                <span className="min-w-0 flex-1 break-words">{t.brokerName ?? '沒有指派'}</span>
                {editable && (
                  <Button size="sm" variant="outline" aria-label={`${t.brokerName ? '改派經紀人' : '指派經紀人'}（租賃案件 ${t.label}）`} onClick={() => setActive({ kind: 'assign', task: t })}>
                    {t.brokerName ? '改派經紀人' : '指派經紀人'}
                  </Button>
                )}
              </div>
              <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="w-28 shrink-0 text-muted-foreground">不動產說明書</span>
                <span className="min-w-0 flex-1 break-words">
                  {t.disclosureFileName ? `${t.disclosureFileName}（${documentStatusText({ type: 'property_disclosure', status: t.disclosureStatus })}）` : '還沒上傳'}
                </span>
                {editable && !locked && (
                  <Button size="sm" variant="outline" aria-label={`${t.disclosureFileName ? '換一份不動產說明書' : '上傳不動產說明書'}（租賃案件 ${t.label}）`} onClick={() => setActive({ kind: 'upload', task: t })}>
                    {t.disclosureFileName ? '換一份不動產說明書' : '上傳不動產說明書'}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p role="status" className="mt-2 text-sm text-muted-foreground empty:hidden">
        {notice}
      </p>
      {brokering.canEdit && (
        <Dialog open={active !== null} onOpenChange={(next) => !next && close()}>
          <DialogContent showCloseButton={false}>
            {active?.kind === 'assign' && (
              <>
                <DialogHeader>
                  <DialogTitle>{active.task.brokerName ? '改派經紀人' : '指派經紀人'}</DialogTitle>
                  <DialogDescription>租賃案件 {active.task.label} 的不動產說明書由這位經紀人簽章。租約送簽之後不能改派。</DialogDescription>
                </DialogHeader>
                <AssignBrokerForm
                  candidates={brokering.candidates}
                  current={active.task.brokerEmploymentId}
                  busy={busy}
                  error={error}
                  onCancel={close}
                  onEdit={() => setError(null)}
                  onSubmit={(employmentId) => void run(() => assignBroker(caseId, active.task.leaseCaseId, employmentId))}
                />
              </>
            )}
            {active?.kind === 'upload' && (
              <>
                <DialogHeader>
                  <DialogTitle>{active.task.disclosureFileName ? '換一份不動產說明書' : '上傳不動產說明書'}</DialogTitle>
                  <DialogDescription>租賃案件 {active.task.label}。上傳後，擬約的主辦組織才能送簽說明書。</DialogDescription>
                </DialogHeader>
                <UploadDisclosureForm
                  replacing={active.task.disclosureFileName !== null}
                  busy={busy}
                  error={error}
                  onCancel={close}
                  onEdit={() => setError(null)}
                  onSubmit={(file) => void run(() => uploadDisclosure(caseId, active.task.leaseCaseId, file))}
                />
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
