'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import { cn } from '@/lib/utils';
import { errorProps } from '@/components/field-error';
import { addCoLessee } from './members-api';

// 案件詳情的「案件成員」區（#966，ADR-0023 決議 5）：列出這件案件的當事人與關係；主辦組織的管理員與業務人員得加入共同承租人。
// 能不能加入由載入時判斷（canAddCoLessee），真正的檢查在 POST /api/cases/[id]/members。別的組織的成員只看到關係與姓名。
// 加入的欄位只有姓名與 email 兩個，用對話框；結果寫在區塊裡的狀態文字，成功後重新讀取頁面。

const ERROR_ID = 'co-lessee-error';

export default function CaseMembers({ caseId, members, canAddCoLessee }: { caseId: string; members: readonly CaseDetailMember[]; canAddCoLessee: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const active = members.filter((m) => m.active).length;

  if (members.length === 0 && !canAddCoLessee) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await addCoLessee(caseId, { name, email });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(result.message);
    setName('');
    setEmail('');
    setOpen(false);
    startRefresh(() => router.refresh());
  };

  return (
    <section aria-label="案件成員">
      <div className="flex min-h-9 items-center gap-2 text-sm">
        <h2 className="font-medium">案件成員</h2>
        <span className="text-muted-foreground tabular-nums">{active}</span>
        {canAddCoLessee && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setOpen(true)}>
            加入共同承租人
          </Button>
        )}
      </div>
      <ul className="border-t">
        {members.map((m) => (
          <li key={m.id} className="flex min-h-11 items-start gap-3 border-b px-1 py-2 text-sm">
            <span className="w-24 shrink-0 text-muted-foreground">{m.relationLabel}</span>
            <div className="min-w-0 flex-1">
              <p className={cn('break-words', !m.active && 'text-muted-foreground')}>{m.name}</p>
              {m.email && <p className="break-all text-xs text-muted-foreground">{m.email}</p>}
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">
              {m.joinedOn}
              {!m.active && '・已結束'}
            </span>
          </li>
        ))}
      </ul>
      <p role="status" className="mt-2 text-sm text-muted-foreground empty:hidden">
        {refreshing ? '重新讀取中…' : notice}
      </p>
      {canAddCoLessee && (
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setError(null);
          }}
        >
          <DialogContent showCloseButton={false}>
            <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
              <DialogHeader>
                <DialogTitle>加入共同承租人</DialogTitle>
                <DialogDescription>對方用這個 email 登入後，就能看到這件案件中與他有關的部分。</DialogDescription>
              </DialogHeader>
              {/* 填的是別人的資料：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去 */}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="co-lessee-name">姓名</Label>
                <Input id="co-lessee-name" value={name} required autoComplete="section-cotenant name" {...errorProps(error !== null, ERROR_ID)} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="co-lessee-email">Email</Label>
                <Input id="co-lessee-email" type="email" inputMode="email" value={email} required autoComplete="section-cotenant email" {...errorProps(error !== null, ERROR_ID)} onChange={(e) => setEmail(e.target.value)} />
              </div>
              {error && (
                <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  取消
                </Button>
                <Button type="submit" disabled={busy} aria-busy={busy}>
                  {busy ? '加入中…' : '加入'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
