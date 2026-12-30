'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { createInspection, listInspections } from '@/components/inspection/inspection-api';
import { awaitsCertificate, hasCertificate } from '@/components/inspection/move-out-view';
import { handoverKinds } from '@/lib/case-detail/handover';
import type { CaseDetailMember } from '@/lib/case-detail/view';
import type { InspectionKind, InspectionView } from '@/lib/inspection-records/types';
import { createBlockedCode, CREATE_BLOCKED_CODES, INSPECTION_KIND_TEXT, INSPECTION_STATE_LABELS, INSPECTION_TEXT, inspectionErrorText } from '@/lib/labels/inspection-labels';
import HandoverCertificate from './HandoverCertificate';
import HandoverComparison from './HandoverComparison';
import HandoverDraft from './HandoverDraft';
import HandoverNotes from './HandoverNotes';
import HandoverRecord from './HandoverRecord';
import CaseMoveOutStart from './CaseMoveOutStart';
import CaseMoveOutCancel, { canCancelMoveOut } from './CaseMoveOutCancel';
import CaseMoveOutReevaluate, { canReevaluateMoveOut } from './CaseMoveOutReevaluate';

// 新版案件詳情「點交與修繕」頁籤的點交部分（#1040，規格 #1028 的 R5、R6、R9、R11）。
// 入住點交與退租點交各一區：還沒有時寫原因與建立入口；草稿用表單；送出後唯讀，列出每位承租人的確認與「記錄現場確認」；
// 租賃代管、包租與轉租案件的點交紀錄確認後，下面接點交證明（簽署進度與取得簽署連結）。
// 這個頁籤只在使用者有頁籤內容時才掛載（#1046），所以只有切到它才呼叫 API。權限與狀態的檢查在 API：
// 控制項需要伺服器回的 meta.canWrite；讀不到時寫「目前無法操作」，不在畫面另外判斷。
// 送簽選專任管理人員、記錄「點交證明在系統外完成」、退租對照入住（#1100）。
// 點交照片與補充紀錄（送出後只能新增補充，#1100）。草稿的照片上傳與移除（#1103）。
// 發起退租與結束原因（#1043）在生效中的點交區下面；取消退租（#1043，R10）在退租中的點交區下面；退租點交已完成而案件還在退租中時，同一個位置改放「重新檢查退租進度」（#1720）；催告與視為完成還沒做；報修歸 #1041；點交通知承租人的狀態歸 #1090（API 還沒有）。

export interface CaseHandoverProps {
  caseId: string;
  caseKind: string;
  caseState: string;
  businessType: string | null;
  members: readonly CaseDetailMember[];
}

export type HandoverLoad = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; views: InspectionView[]; canWrite: boolean };

export interface HandoverBodyProps extends CaseHandoverProps {
  load: HandoverLoad;
  creating: InspectionKind | null;
  createFailure: { kind: InspectionKind; code: string | null; message: string } | null;
  onCreate: (kind: InspectionKind) => void;
  onChanged: (view: InspectionView, caseAdvanced: boolean) => void;
  onChangedCase: () => void;
  /** 補充紀錄成功後重新讀取點交紀錄。 */
  onReload?: () => Promise<void>;
  /** 取消退租成功之後：重新讀取點交紀錄與案件。 */
  onCancelled?: () => void | Promise<void>;
}

function SectionHead({ title, state }: { title: string; state?: string }) {
  return (
    <div className="flex min-h-9 items-center gap-2 text-sm">
      <h2 className="font-medium">{title}</h2>
      {state && <Badge variant="outline">{state}</Badge>}
    </div>
  );
}

/** 頁籤內容的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function HandoverBody(props: HandoverBodyProps) {
  const { caseId, caseKind, caseState, businessType, members, load, creating, createFailure, onCreate, onChanged, onChangedCase, onReload, onCancelled } = props;
  if (load.status === 'loading') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {INSPECTION_TEXT.loading}
      </p>
    );
  }
  if (load.status === 'unavailable') {
    return (
      <section aria-label="點交">
        <SectionHead title="點交" />
        <div className="border-t py-3 text-sm">
          <p className="font-medium">{INSPECTION_TEXT.unavailable}</p>
          <p className="mt-1 break-words text-muted-foreground">{INSPECTION_TEXT.unavailableDetail}</p>
        </div>
      </section>
    );
  }

  const kinds = handoverKinds(caseKind, caseState as Parameters<typeof handoverKinds>[1], load.views.map((v) => v.record.kind));
  return (
    <>
      {kinds.map((kind) => {
        const text = INSPECTION_KIND_TEXT[kind];
        const view = load.views.find((v) => v.record.kind === kind);
        if (!view) {
          const failed = createFailure?.kind === kind ? createFailure : null;
          const blocked = createBlockedCode(caseKind, caseState, kind) ?? (failed?.code && (CREATE_BLOCKED_CODES as readonly string[]).includes(failed.code) ? failed.code : null);
          return (
            <section key={kind} aria-label={text.label}>
              <SectionHead title={text.label} />
              <div className="flex flex-col gap-3 border-t py-3 text-sm">
                <p className="font-medium">{text.emptyTitle}</p>
                <p className="break-words text-muted-foreground">{blocked ? inspectionErrorText(blocked, null, kind) : load.canWrite ? text.emptyDetail : text.readOnlyEmpty}</p>
                {failed && !blocked && (
                  <p role="alert" className="break-words text-destructive">
                    {inspectionErrorText(failed.code, failed.message, kind)}
                  </p>
                )}
                {load.canWrite && !blocked && (
                  <div>
                    <Button size="sm" variant="outline" disabled={creating !== null} aria-busy={creating === kind} onClick={() => onCreate(kind)}>
                      {creating === kind ? '建立中…' : text.createButton}
                    </Button>
                  </div>
                )}
              </div>
            </section>
          );
        }
        const { record } = view;
        const showCertificate = record.state === 'confirmed' && hasCertificate(caseKind, businessType);
        return (
          <section key={kind} aria-label={text.label}>
            <SectionHead title={text.label} state={INSPECTION_STATE_LABELS[record.state]} />
            {record.state === 'draft' && load.canWrite ? (
              <div className="border-t pt-4">
                <HandoverDraft key={record.id} caseId={caseId} kind={kind} view={view} onChanged={(next) => onChanged(next, false)} />
                {view.comparison && (
                  <div className="mt-6">
                    <HandoverComparison data={view.comparison} draft />
                  </div>
                )}
              </div>
            ) : (
              <div className="border-t pt-3">
                {record.state === 'draft' && <p className="mb-3 text-sm text-muted-foreground">{INSPECTION_TEXT.readOnlyDraft}</p>}
                <HandoverRecord caseId={caseId} kind={kind} view={view} members={members} canWrite={load.canWrite} awaitsCertificate={kind === 'move_out' && awaitsCertificate(caseKind, businessType)} onChanged={onChanged}>
                  {showCertificate && <HandoverCertificate caseId={caseId} inspectionId={record.id} kind={kind} caseKind={caseKind} caseState={caseState} canWrite={load.canWrite} externalSummary={view.certificateExternalCompletion ?? null} onChangedCase={onChangedCase} />}
                  {view.comparison && <HandoverComparison data={view.comparison} />}
                  {record.state !== 'draft' && <HandoverNotes caseId={caseId} inspectionId={record.id} recordState={record.state} canWrite={load.canWrite} photos={view.photos} supplements={view.supplements} rows={record.rows} onAdded={onReload ?? (async () => undefined)} />}
                </HandoverRecord>
              </div>
            )}
          </section>
        );
      })}
      {/* 發起退租（#1043）：只有生效中、而且有寫入權限時；沒有權限的人看不到入口（伺服器仍會檢查） */}
      {caseState === 'active' && kinds.length > 0 && load.canWrite && <CaseMoveOutStart caseId={caseId} caseKind={caseKind} />}
      {/* 取消退租（#1043，R10）：退租點交是草稿或待承租人確認時。已確認或視為完成時不顯示 */}
      {load.canWrite && canCancelMoveOut(caseState, load.views.find((v) => v.record.kind === 'move_out')?.record.state) && <CaseMoveOutCancel caseId={caseId} onCancelled={onCancelled ?? (async () => undefined)} />}
      {/* 重新檢查（#1720）：退租點交已確認或視為完成、案件卻還在退租中。取消退租這時不能用，這是出口 */}
      {load.canWrite && canReevaluateMoveOut(caseState, load.views.find((v) => v.record.kind === 'move_out')?.record.state) && <CaseMoveOutReevaluate caseId={caseId} onAdvanced={onCancelled ?? (async () => undefined)} />}
    </>
  );
}

export default function CaseHandover(props: CaseHandoverProps) {
  const { caseId } = props;
  const router = useRouter();
  const [load, setLoad] = useState<HandoverLoad>({ status: 'loading' });
  const [creating, setCreating] = useState<InspectionKind | null>(null);
  const [createFailure, setCreateFailure] = useState<HandoverBodyProps['createFailure']>(null);
  const [, startRefresh] = useTransition();

  const reload = useCallback(async () => {
    const result = await listInspections(caseId);
    setLoad(result.ok ? { status: 'ready', views: result.data, canWrite: result.meta?.canWrite === true } : { status: 'unavailable' });
  }, [caseId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const refreshCase = () => startRefresh(() => router.refresh());

  const onCreate = async (kind: InspectionKind) => {
    setCreating(kind);
    setCreateFailure(null);
    const result = await createInspection(caseId, kind);
    setCreating(null);
    if (!result.ok) {
      setCreateFailure({ kind, code: result.code, message: result.message });
      // 已經有了：別的視窗剛建立過。重新讀，讓畫面換成那一筆
      if (result.code === 'already_exists') await reload();
      return;
    }
    await reload();
  };

  const onChanged = (view: InspectionView, caseAdvanced: boolean) => {
    setLoad((prev) => (prev.status === 'ready' ? { ...prev, views: prev.views.map((v) => (v.record.id === view.record.id ? view : v)) } : prev));
    // 案件因此進了結算中：狀態標籤、下一步與頁籤要跟著更新
    if (caseAdvanced) refreshCase();
  };

  // 案件回到生效中：同時重新讀點交紀錄（被撤回的退租點交讀不到）與案件，這一區換成「發起退租」
  const onCancelled = async () => {
    refreshCase();
    await reload();
  };

  return <HandoverBody {...props} load={load} creating={creating} createFailure={createFailure} onCreate={(k) => void onCreate(k)} onChanged={onChanged} onChangedCase={refreshCase} onReload={reload} onCancelled={onCancelled} />;
}
