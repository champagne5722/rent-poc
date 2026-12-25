'use client';

import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Button } from '@/components/reui/ui/button';
import { SeatPicker } from '@/components/case-detail/handover/HandoverPractitioner';
import { PRACTITIONER_ANCHOR, PRACTITIONER_AREA_TITLE } from '@/lib/contract-draft/spec';
import { signerRoleTitle, type ContractType } from '@/lib/labels';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { AssignState } from '@/lib/contract-draft/practitioner-assigner';

// 草稿的執業人員簽章區（#1282）。業者在這裡選執業主體、當事人簽署人與執業人員；人選只來自自家組織在平台登錄的人員，不開放手填。
// 選單與點交證明選專任管理人員共用 SeatPicker（資格判斷在後端的候選清單，這裡不另寫）。簽署人的 Email 由伺服端帶入，畫面不顯示。
// 需要執業人員簽章的合約才有這一區；草稿以外的狀態與沒有指派權限的人只看已指派的人。什麼時候存、失敗怎麼辦在 practitioner-assigner。
// 儲存中選單不停用：停用會讓鍵盤焦點掉出去，選擇改由 assigner 排隊。

export type PractitionerAreaState = { status: 'loading'; /** 讀不到之後重新讀取：不論合約是否需要執業人員，都要有讀取中的回饋。 */ retry?: boolean } | { status: 'unavailable'; message: string } | { status: 'ready'; payload: PractitionerPayload };

/** edit：能選。left_draft：合約已離開草稿。no_permission：沒有指派執業人員的權限。 */
export type PractitionerAreaMode = 'edit' | 'left_draft' | 'no_permission';

interface Props {
  contractType: ContractType;
  state: PractitionerAreaState;
  /** 這份合約的簽署序列有執業人員席位。讀取中只有這種合約才佔位。 */
  expected: boolean;
  /** 畫面上目前的選擇，可能還沒選完。 */
  assignments: readonly PractitionerAssignmentInput[];
  onChange: (next: PractitionerAssignmentInput[]) => void;
  mode: PractitionerAreaMode;
  assign: AssignState;
  /** 儲存失敗後再送一次，或已存好但重讀失敗後重新讀取。 */
  onRetry: () => void;
  /** 候選清單第一次讀不到時重新讀取。 */
  onReload: () => void;
}

const HEADING = 'min-h-9 border-b text-sm font-medium leading-9';
const HINT = 'break-words text-sm text-muted-foreground';

export default function PractitionerArea({ contractType, state, expected, assignments, onChange, mode, assign, onRetry, onReload }: Props) {
  if (state.status === 'loading' && !expected && !state.retry) return null;
  const frame = (children: React.ReactNode) => (
    <section id={PRACTITIONER_ANCHOR} tabIndex={-1} aria-labelledby="sec-practitioner" aria-busy={assign.kind === 'saving'} className="flex flex-col gap-3">
      <h2 id="sec-practitioner" className={HEADING}>
        {PRACTITIONER_AREA_TITLE}
      </h2>
      {children}
    </section>
  );
  if (state.status === 'loading') {
    return frame(
      <p role="status" className={HINT}>
        正在讀取執業人員的候選清單
      </p>,
    );
  }
  if (state.status === 'unavailable') {
    return frame(
      <Alert variant="destructive">
        <AlertTitle>讀不到執業人員的候選清單</AlertTitle>
        <AlertDescription className="break-words">{state.message}</AlertDescription>
        <Button type="button" variant="outline" size="sm" className="mt-2 w-fit" onClick={onReload}>
          重新讀取
        </Button>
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

  if (mode !== 'edit') {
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
        {mode === 'no_permission' && <p className={HINT}>你沒有指派執業人員的權限，請洽案件的管理者。</p>}
      </>,
    );
  }

  return frame(
    <>
      {seats.some((seat) => !seat.external) && <p className={HINT}>每個席位選完執業主體與執業人員（需要時含當事人簽署人）就會儲存，人選只列自家組織目前可簽章的人。</p>}
      <div className="flex flex-col gap-4">
        {seats.map((seat) =>
          seat.external ? (
            <div key={seat.ruleId} className="flex flex-col gap-1">
              <p className="text-sm font-medium">{seat.label}</p>
              <p className={HINT}>{seat.notice}</p>
            </div>
          ) : (
            <SeatPicker key={seat.ruleId} contractType={contractType} seat={seat} assignments={assignments} onChange={onChange} />
          ),
        )}
      </div>
      {payload.evaluation.merges.map((m) => (
        <div key={m.practitionerRuleId} className="flex flex-col gap-1 rounded-md border p-3 text-sm">
          <p className="font-medium">{`${m.name}同時是${signerRoleTitle(m.partyRole, contractType)}的當事人簽署人與執業人員`}</p>
          <p className="text-muted-foreground">送簽時合併為一位簽署人，只簽一次，兩個角色的簽名框都由這位簽署。</p>
        </div>
      ))}
      {assign.kind === 'error' && (
        <Alert variant="destructive">
          <AlertTitle>執業人員還沒有存下來</AlertTitle>
          <AlertDescription className="break-words">{assign.message}</AlertDescription>
          <Button type="button" variant="outline" size="sm" className="mt-2 w-fit" onClick={onRetry}>
            再試一次
          </Button>
        </Alert>
      )}
      {assign.kind === 'loading' && (
        <p role="status" className={HINT}>
          正在讀取執業人員的最新內容
        </p>
      )}
      {assign.kind === 'reread_failed' && (
        <div role="status" className="flex flex-col items-start gap-2 text-sm">
          <p className="break-words">{assign.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            重新讀取
          </Button>
        </div>
      )}
    </>,
  );
}
