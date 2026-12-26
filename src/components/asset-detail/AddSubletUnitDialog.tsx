'use client';

// 資產詳情的「新增分租單位」（#1123 第 4 項，舊畫面的 SubletModal 在 #903 移除；ADR-0025 決議 13）。
// 房號只存標籤，單位後綴由平台發號。整戶仍在租期內時，第一次送出會被擋下，確認後帶 confirmed 再送一次（P0-06 AC4）。
// 成功後重新載入資產詳情，新單位出現在「租賃單位」分頁；回饋留在按鈕旁，對話框關閉後仍看得到。

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { subletFormIssue, submitSubletUnit, type SubletFormValues } from '@/lib/asset-detail/sublet-submit';
import { MAX_SUBLET_FLOOR, MAX_SUBLET_LABEL, MAX_SUBLET_NAME } from '@/lib/properties/sublet';
import { PROPERTY_TYPES } from '@/lib/types';

export const SUBLET_TEXT = {
  open: '新增分租單位',
  confirmTitle: '整戶仍在租期內',
  confirmBody: '這個物件的整戶有已完成且租期未屆滿的租賃合約。仍要新增分租單位嗎？',
  /** 整戶的案件已交給別的組織接手：只說有人占用，不說租期與合約（#1594） */
  occupiedTitle: '這個單位有人占用',
  occupiedBody: '仍要新增分租單位嗎？',
  confirmOk: '仍要新增',
  submit: '新增',
  cancel: '取消',
} as const;

const EMPTY: SubletFormValues = { label: '', floor: '', name: '', type: '套房' };

export default function AddSubletUnitDialog({ propertyId, title }: { propertyId: string; title: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<SubletFormValues>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [occupied, setOccupied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const set = <K extends keyof SubletFormValues>(key: K, value: SubletFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    if (error) setError(null);
  };

  const send = async (confirmed: boolean) => {
    const issue = subletFormIssue(values);
    if (issue) {
      setError(issue);
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await submitSubletUnit(propertyId, values, confirmed);
    setBusy(false);
    if (outcome.kind === 'needs_confirmation') {
      setOccupied(outcome.occupied === true);
      setConfirming(true);
      return;
    }
    if (outcome.kind === 'failed') {
      setConfirming(false);
      setError(outcome.message);
      return;
    }
    setDone(outcome.suffix ? `已新增分租單位，後綴 ${outcome.suffix}` : '已新增分租單位');
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setValues(EMPTY);
            setError(null);
            setConfirming(false);
            setDone(null);
          }
        }}
      >
        <DialogTrigger asChild>
          <Button size="sm" variant="outline">
            {SUBLET_TEXT.open}
          </Button>
        </DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{SUBLET_TEXT.open}</DialogTitle>
            <DialogDescription>新單位與「{title}」在同一個物件下。單位後綴由平台發號，房號只是標籤，之後改房號不會改後綴。</DialogDescription>
          </DialogHeader>
          {confirming ? (
            <div role="alert" className="flex flex-col gap-1 rounded-md border px-3 py-2 text-sm">
              <p className="font-medium">{occupied ? SUBLET_TEXT.occupiedTitle : SUBLET_TEXT.confirmTitle}</p>
              <p>{occupied ? SUBLET_TEXT.occupiedBody : SUBLET_TEXT.confirmBody}</p>
            </div>
          ) : (
            <form
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void send(false);
              }}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="sublet-label">房號</Label>
                <Input id="sublet-label" value={values.label} maxLength={MAX_SUBLET_LABEL + 10} placeholder="例：301" aria-invalid={error ? true : undefined} aria-describedby={error ? 'sublet-error' : undefined} onChange={(e) => set('label', e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="sublet-floor">樓層（選填）</Label>
                <Input id="sublet-floor" value={values.floor} maxLength={MAX_SUBLET_FLOOR + 10} placeholder="例：3F" aria-invalid={error ? true : undefined} aria-describedby={error ? 'sublet-error' : undefined} onChange={(e) => set('floor', e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="sublet-name">物件名稱（選填）</Label>
                <Input id="sublet-name" value={values.name} maxLength={MAX_SUBLET_NAME + 10} placeholder={`${title} 房號`} aria-invalid={error ? true : undefined} aria-describedby={error ? 'sublet-error sublet-name-hint' : 'sublet-name-hint'} onChange={(e) => set('name', e.target.value)} />
                <p id="sublet-name-hint" className="text-xs text-muted-foreground">
                  沒填時用「物件名稱 加 房號」。
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="sublet-type">型態</Label>
                <NativeSelect id="sublet-type" className="w-full" value={values.type} onChange={(e) => set('type', e.target.value as SubletFormValues['type'])}>
                  {PROPERTY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </form>
          )}
          {error && (
            <p id="sublet-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button size="sm" variant="outline" disabled={busy}>
                {SUBLET_TEXT.cancel}
              </Button>
            </DialogClose>
            <Button size="sm" disabled={busy} onClick={() => void send(confirming)}>
              {confirming ? SUBLET_TEXT.confirmOk : SUBLET_TEXT.submit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {done && (
        <p role="status" className="text-xs text-muted-foreground">
          {done}
        </p>
      )}
    </>
  );
}
