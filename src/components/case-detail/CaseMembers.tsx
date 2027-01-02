'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import type { CaseDetailConsentDelivery, CaseDetailMember } from '@/lib/case-detail/view';
import { cn } from '@/lib/utils';
import { errorProps } from '@/components/field-error';
import { addCoLessee } from './members-api';
import CorrectEmailDialog, { CORRECT_EMAIL_TEXT } from './CorrectEmailDialog';
import MemberNameDialog, { MEMBER_NAME_TEXT, memberLabel } from './MemberNameDialog';

// 案件詳情的「案件成員」區（#966，ADR-0023 決議 5）：列出這件案件的當事人與關係；主辦組織的管理員與業務人員得加入共同承租人。
// 能不能加入由載入時判斷（canAddCoLessee），真正的檢查在 POST /api/cases/[id]/members。別的組織的成員只看到關係與姓名。
// 加入的欄位只有姓名與 email 兩個，用對話框；結果寫在區塊裡的狀態文字，成功後重新讀取頁面。
// 更正 Email（#1051）：有效的承租人與共同承租人各有「更正 Email」，條件和加入共同承租人相同（case_member.manage，案件還沒結案或放棄）。
// 舊 Email 立即失效，所以送出前先再次確認（對話框在 CorrectEmailDialog）；轉租案件已送簽時，確認文字另寫明先前的轉租同意確認書連結會立刻失效。
// 姓名（migration 0611）：承租人與共同承租人的姓名是主辦組織自己填的，只存在這件案件。沒有填過的顯示「未填姓名」，
// 有效的列各有「填寫姓名」或「修改姓名」，條件和更正 Email 相同（對話框在 MemberNameDialog）。只改這一列的姓名，Email、對方的帳號與合約上的姓名都不變。

const ERROR_ID = 'co-lessee-error';
const NAME_NOTICE_ID = 'co-lessee-name-notice';

/**
 * 加入共同承租人的兩個欄位。這是第一次填這個人姓名的地方，所以填之前就要看到姓名會給誰看（#1783），文字和補填姓名的對話框同一份。
 * 填的是別人的資料：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去。
 */
export function CoLesseeFields({ name, email, error, onName, onEmail }: { name: string; email: string; error: string | null; onName: (value: string) => void; onEmail: (value: string) => void }) {
  const invalid = errorProps(error !== null, ERROR_ID);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="co-lessee-name">姓名</Label>
        <p id={NAME_NOTICE_ID} className="text-sm text-muted-foreground">
          {MEMBER_NAME_TEXT.description}
        </p>
        <Input
          id="co-lessee-name"
          value={name}
          required
          autoComplete="section-cotenant name"
          {...invalid}
          aria-describedby={[NAME_NOTICE_ID, invalid['aria-describedby']].filter(Boolean).join(' ')}
          onChange={(e) => onName(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="co-lessee-email">Email</Label>
        <Input id="co-lessee-email" type="email" inputMode="email" value={email} required autoComplete="section-cotenant email" {...invalid} onChange={(e) => onEmail(e.target.value)} />
      </div>
      {error && (
        <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

export default function CaseMembers({
  caseId,
  members,
  canAddCoLessee,
  canCorrectEmail = false,
  consent = null,
}: {
  caseId: string;
  members: readonly CaseDetailMember[];
  canAddCoLessee: boolean;
  /** 能更正承租人與共同承租人的 Email（#1051）。 */
  canCorrectEmail?: boolean;
  /** 轉租案件的交付區資料：更正 email 的確認文字依它寫先前的轉租同意確認書連結會不會失效。 */
  consent?: CaseDetailConsentDelivery | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [correcting, setCorrecting] = useState<CaseDetailMember | null>(null);
  const [naming, setNaming] = useState<CaseDetailMember | null>(null);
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
    // id 是送簽被擋與收款帳戶持有人選單「到案件成員填寫姓名」連結的錨點（caseMembersHref）；捲動時不被固定的頁首蓋住
    <section id="case-members" aria-label="案件成員" className="scroll-mt-20">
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
              <p className={cn('break-words', (!m.active || !m.name) && 'text-muted-foreground')}>{m.name || MEMBER_NAME_TEXT.missing}</p>
              {m.email && <p className="break-all text-xs text-muted-foreground">{m.email}</p>}
              {/* 按鈕放在姓名與 email 下方，不佔右側欄：長姓名與長 email 在窄螢幕能換行，不被按鈕擠壓 */}
              {canCorrectEmail && m.tenant && m.active && (
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`${m.name ? MEMBER_NAME_TEXT.edit : MEMBER_NAME_TEXT.fill}：${memberLabel(m)}`}
                    onClick={() => setNaming(m)}
                  >
                    {m.name ? MEMBER_NAME_TEXT.edit : MEMBER_NAME_TEXT.fill}
                  </Button>
                  <Button size="sm" variant="outline" aria-label={CORRECT_EMAIL_TEXT.buttonLabel(memberLabel(m))} onClick={() => setCorrecting({ ...m, name: memberLabel(m) })}>
                    {CORRECT_EMAIL_TEXT.button}
                  </Button>
                </div>
              )}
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
              <CoLesseeFields name={name} email={email} error={error} onName={setName} onEmail={setEmail} />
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
      {canCorrectEmail && (
        <MemberNameDialog
          caseId={caseId}
          member={naming}
          onClose={() => setNaming(null)}
          onDone={(message) => {
            setNotice(message);
            setNaming(null);
            startRefresh(() => router.refresh());
          }}
        />
      )}
      {canCorrectEmail && (
        <CorrectEmailDialog
          caseId={caseId}
          member={correcting}
          consent={consent}
          onClose={() => setCorrecting(null)}
          onDone={(message) => {
            setNotice(message);
            setCorrecting(null);
            startRefresh(() => router.refresh());
          }}
        />
      )}
    </section>
  );
}
