'use client';

import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { SeatPicker } from '@/components/case-detail/handover/HandoverPractitioner';
import { PRACTITIONER_ANCHOR } from '@/lib/contract-draft/spec';
import { PRACTITIONER_TITLE, signerRoleTitle, type ContractType } from '@/lib/labels';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';

// 草稿的執業人員簽章區（#1282）。業者在這裡選執業主體、當事人簽署人與執業人員；人選只來自自家組織在平台登錄的人員，不開放手填。
// 選單與點交證明選專任管理人員共用 SeatPicker（資格判斷在後端的候選清單，這裡不另寫）。簽署人的 Email 由伺服端帶入，畫面不顯示。
// 需要執業人員簽章的合約才有這一區；草稿以外的狀態只列已指派的人。什麼時候存在 lib/contract-draft/practitioner-save。

export type PractitionerAreaState = { status: 'loading' } | { status: 'unavailable'; message: string } | { status: 'ready'; payload: PractitionerPayload };

interface Props {
  contractType: ContractType;
  state: PractitionerAreaState;
  /** 畫面上目前的選擇，可能還沒選完。 */
  assignments: readonly PractitionerAssignmentInput[];
  onChange: (next: PractitionerAssignmentInput[]) => void;
  /** 草稿以外的狀態：只列已指派的人。 */
  readOnly: boolean;
  /** 儲存失敗的原因。 */
  error?: string | null;
  /** 儲存中或候選清單更新中，選單暫停。 */
  busy?: boolean;
}

const HEADING = 'min-h-9 border-b text-sm font-medium leading-9';
const HINT = 'break-words text-sm text-muted-foreground';

export default function PractitionerArea({ contractType, state, assignments, onChange, readOnly, error = null, busy = false }: Props) {
  if (state.status === 'loading') return null;
  const frame = (children: React.ReactNode) => (
    <section id={PRACTITIONER_ANCHOR} tabIndex={-1} aria-labelledby="sec-practitioner" className="flex flex-col gap-3">
      <h2 id="sec-practitioner" className={HEADING}>
        {PRACTITIONER_TITLE}簽章
      </h2>
      {children}
    </section>
  );
  if (state.status === 'unavailable') {
    return frame(
      <Alert variant="destructive">
        <AlertTitle>讀不到執業人員的候選清單</AlertTitle>
        <AlertDescription className="break-words">{state.message}</AlertDescription>
      </Alert>,
    );
  }
  const { payload } = state;
  if (!payload.options.available) {
    return frame(
      <Alert variant="destructive">
        <AlertTitle>目前無法指派執業人員</AlertTitle>
        <AlertDescription className="break-words">{payload.options.reason}</AlertDescription>
      </Alert>,
    );
  }
  const seats = payload.options.seats;
  if (seats.length === 0) return null;

  if (readOnly) {
    return frame(
      <>
        <dl className="border-t">
          {seats.map((seat) => {
            const printed = payload.printed[seat.ruleId];
            return (
              <div key={seat.ruleId} className="flex min-h-11 items-start gap-2.5 border-b px-1 py-2 text-sm">
                <dt className="w-[11em] shrink-0 text-muted-foreground">{seat.label}</dt>
                <dd className="min-w-0 flex-1 break-words">{seat.external ? seat.notice : printed ? `${printed.name}（${printed.entityName}）` : '尚未指派'}</dd>
              </div>
            );
          })}
        </dl>
        <p className={HINT}>這份合約已離開草稿，執業人員不能再修改。要改，請撤回後複製為新草稿。</p>
      </>,
    );
  }

  return frame(
    <>
      <p className={HINT}>依簽署序列，這份合約需要執業人員簽章。人選來自自家組織在平台登錄的人員，只列目前可簽章的人。三項都選完才會儲存。</p>
      <fieldset disabled={busy} className="flex flex-col gap-4 border-0 p-0">
        {seats.map((seat) =>
          seat.external ? (
            <div key={seat.ruleId} className="flex flex-col gap-1">
              <p className="text-sm font-medium">{seat.label}</p>
              <p className={HINT}>{seat.notice}</p>
            </div>
          ) : (
            <SeatPicker key={seat.ruleId} contractType={contractType} seat={seat} assignments={assignments} onChange={onChange} disabled={busy} />
          ),
        )}
      </fieldset>
      {payload.evaluation.merges.map((m) => (
        <Alert key={m.practitionerRuleId}>
          <AlertTitle>{`${m.name}同時是${signerRoleTitle(m.partyRole, contractType)}的當事人簽署人與${PRACTITIONER_TITLE}`}</AlertTitle>
          <AlertDescription>送簽時合併為一位簽署人，只簽一次，兩個角色的簽名框都由這位簽署。</AlertDescription>
        </Alert>
      ))}
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </>,
  );
}

