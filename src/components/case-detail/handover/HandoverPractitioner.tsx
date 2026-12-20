'use client';

import { useId } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Label } from '@/components/reui/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/reui/ui/native-select';
import { assignmentOf, pickEntity, pickPartySigner, pickPractitioner } from '@/lib/case-detail/handover-practitioner';
import { signerRoleTitle, type ContractType } from '@/lib/labels';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOption, SeatOptions } from '@/lib/practitioner-assignment/service';

// 點交證明送簽時選專任管理人員（#1100，規格 #1028 R11）。租賃代管案件的合約沒有專任管理人員席位，送簽前檢查會列出「尚未指派」，
// 業者在這裡從候選清單（certificates/[certId]/practitioner-options）選人，選的人帶進送簽前檢查與送簽。
// 人選只來自自家組織在平台登錄的人員，不開放手填；簽署人的 Email 由伺服端帶入，畫面不顯示。
// 選單的狀態轉換在 lib/case-detail/handover-practitioner；送簽前檢查的結果由 HandoverCertificate 顯示。

export type PractitionerOptionsState = { status: 'loading' } | { status: 'unavailable'; message: string } | { status: 'ready'; options: SeatOptions };

export interface PractitionerPickerProps {
  contractType: ContractType;
  options: PractitionerOptionsState;
  assignments: readonly PractitionerAssignmentInput[];
  onChange: (next: PractitionerAssignmentInput[]) => void;
  disabled?: boolean;
}

function SeatPicker({ contractType, seat, assignments, onChange, disabled }: { contractType: ContractType; seat: SeatOption; assignments: readonly PractitionerAssignmentInput[]; onChange: PractitionerPickerProps['onChange']; disabled?: boolean }) {
  const scope = useId();
  const current = assignmentOf(assignments, seat.ruleId);
  const entity = seat.entities.find((e) => e.id === current?.entityId);
  const practitioner = entity?.practitioners.find((p) => p.id === current?.practitionerId);
  const blocked = seat.entities.filter((e) => e.blockedReason);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">{seat.label}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${scope}-entity`}>執業主體</Label>
          <NativeSelect id={`${scope}-entity`} className="w-full" disabled={disabled} value={current?.entityId ?? ''} onChange={(e) => onChange(pickEntity(assignments, seat.ruleId, e.target.value))}>
            <NativeSelectOption value="">選擇執業主體</NativeSelectOption>
            {seat.entities.map((e) => (
              <NativeSelectOption key={e.id} value={e.id} disabled={!!e.blockedReason}>
                {e.blockedReason ? `${e.name}（不能選）` : e.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        {seat.partyRole && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${scope}-signer`}>{signerRoleTitle(seat.partyRole, contractType)}的當事人簽署人</Label>
            <NativeSelect id={`${scope}-signer`} className="w-full" disabled={disabled || !entity} value={current?.partySignerId ?? ''} onChange={(e) => onChange(pickPartySigner(assignments, seat.ruleId, e.target.value))}>
              <NativeSelectOption value="">{entity ? '選擇當事人簽署人' : '請先選擇執業主體'}</NativeSelectOption>
              {(entity?.partySigners ?? []).map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${scope}-person`}>執業人員</Label>
          <NativeSelect id={`${scope}-person`} className="w-full" disabled={disabled || !entity} value={current?.practitionerId ?? ''} onChange={(e) => onChange(pickPractitioner(assignments, seat.ruleId, e.target.value))}>
            <NativeSelectOption value="">{entity ? '選擇執業人員' : '請先選擇執業主體'}</NativeSelectOption>
            {(entity?.practitioners ?? []).map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {`${p.name}${p.title ? `（${p.title}）` : ''}${p.renewalWindow ? `・換證期限 ${p.renewalWindow.validUntil}` : ''}`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      {blocked.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>下列執業主體不能選</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              {blocked.map((e) => (
                <li key={e.id} className="break-words">
                  {e.name}：{e.blockedReason}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {practitioner?.renewalWindow && <p className="break-words text-sm text-muted-foreground">{`${practitioner.name}的證書將於 ${practitioner.renewalWindow.validUntil} 期滿。換證窗口內仍可送簽，期滿後不能簽章。`}</p>}
      {entity && entity.practitioners.length === 0 && <p className="break-words text-sm text-muted-foreground">這個執業主體目前沒有可簽章的執業人員。</p>}
      {seat.notice && <p className="break-words text-sm text-muted-foreground">{seat.notice}</p>}
    </div>
  );
}

export function PractitionerPicker({ contractType, options, assignments, onChange, disabled }: PractitionerPickerProps) {
  if (options.status === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {CERTIFICATE_TEXT.optionsLoading}
      </p>
    );
  }
  if (options.status === 'unavailable') {
    return (
      <Alert variant="destructive">
        <AlertTitle>{CERTIFICATE_TEXT.optionsUnavailable}</AlertTitle>
        <AlertDescription className="break-words">{options.message}</AlertDescription>
      </Alert>
    );
  }
  if (!options.options.available) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{CERTIFICATE_TEXT.optionsUnavailable}</AlertTitle>
        <AlertDescription className="break-words">{options.options.reason}</AlertDescription>
      </Alert>
    );
  }
  // 經紀人席位只有說明，沒有選單；全部都是這種席位時，也不用畫
  const seats = options.options.seats;
  if (seats.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{CERTIFICATE_TEXT.practitionerHint}</p>
      {seats.map((seat) =>
        seat.external ? (
          <div key={seat.ruleId} className="flex flex-col gap-1">
            <p className="text-sm font-medium">{seat.label}</p>
            <p className="break-words text-sm text-muted-foreground">{seat.notice}</p>
          </div>
        ) : (
          <SeatPicker key={seat.ruleId} contractType={contractType} seat={seat} assignments={assignments} onChange={onChange} disabled={disabled} />
        ),
      )}
    </div>
  );
}
