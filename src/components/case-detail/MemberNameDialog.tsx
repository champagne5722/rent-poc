'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/reui/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/reui/ui/dialog';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { errorProps } from '@/components/field-error';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import { MEMBER_NAME_MISSING } from '@/lib/member-name-text';
import { setMemberName } from './members-api';

// 案件成員區的「填寫姓名」「修改姓名」對話框（migration 0611）。承租人與共同承租人的姓名是主辦組織自己填的，只存在這件案件。
// 上線前就有的成員，姓名查不出是誰填的，顯示「未填姓名」，由主辦組織在這裡重新填。
// 只改主辦組織替這一列成員填的姓名：對方的 Email、帳號名稱與合約上記載的姓名都不變，所以不需要再次確認。
// 填的姓名只有主辦組織讀得到；例外是點交證明：沒有完成的合約可用時（例如共同承租人），證明上印的是這裡填的。

const ERROR_ID = 'member-name-error';

export const MEMBER_NAME_TEXT = {
  missing: MEMBER_NAME_MISSING,
  fill: '填寫姓名',
  edit: '修改姓名',
  // 簽署文件上的姓名簽的人都看得到（#1783）：填之前必須知道，所以寫在對話框裡，不放 Tooltip
  description: '這個姓名只有你的組織看得到，但會印在點交證明上，簽的人都看得到。已有完成的合約時，點交證明印合約上的姓名。合約上記載的姓名不會改變。',
  save: '儲存',
  busy: '儲存中…',
  cancel: '取消',
} as const;

/** 按鈕與對話框標題裡怎麼稱呼這位成員：有姓名用姓名，沒有用 Email，都沒有用關係。 */
export const memberLabel = (m: Pick<CaseDetailMember, 'name' | 'email' | 'relationLabel'>): string => m.name || m.email || m.relationLabel;

/** 姓名欄位。填的是別人的資料：autocomplete 用 section 前綴，瀏覽器不把使用者自己的資料填進去。 */
export function MemberNameField({ value, error, onChange }: { value: string; error: string | null; onChange: (value: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="member-name">姓名</Label>
      <Input id="member-name" name="name" value={value} required autoComplete="section-cotenant name" {...errorProps(error !== null, ERROR_ID)} onChange={(e) => onChange(e.target.value)} />
      {error && (
        <p id={ERROR_ID} role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

interface Props {
  caseId: string;
  /** 要填寫或修改姓名的成員。null 時對話框關著。 */
  member: CaseDetailMember | null;
  onClose: () => void;
  onDone: (message: string) => void;
}

function Body({ caseId, member, onClose, onDone }: Props & { member: CaseDetailMember }) {
  const [name, setName] = useState(member.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const result = await setMemberName(caseId, member.id, name);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onDone(result.message);
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{`${member.name ? MEMBER_NAME_TEXT.edit : MEMBER_NAME_TEXT.fill}：${memberLabel(member)}`}</DialogTitle>
        <DialogDescription>{MEMBER_NAME_TEXT.description}</DialogDescription>
      </DialogHeader>
      <MemberNameField value={name} error={error} onChange={setName} />
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {MEMBER_NAME_TEXT.cancel}
        </Button>
        <Button type="submit" disabled={busy} aria-busy={busy}>
          {busy ? MEMBER_NAME_TEXT.busy : MEMBER_NAME_TEXT.save}
        </Button>
      </DialogFooter>
    </form>
  );
}

export default function MemberNameDialog(props: Props) {
  const { member, onClose } = props;
  return (
    <Dialog
      open={member !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* 每次打開換一個 key：欄位從這位成員目前的姓名開始，不留上一位的輸入 */}
      <DialogContent showCloseButton={false}>{member && <Body key={member.id} {...props} member={member} />}</DialogContent>
    </Dialog>
  );
}
