'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/reui/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/ui/alert';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import {
  certificateSignedPdfUrl,
  certificatePreviewUrl,
  checkCertificate,
  generateCertificate,
  getCertificateSignLink,
  getCertificateSigning,
  listCertificates,
  loadPractitionerOptions,
  sendCertificate,
  voidCertificate,
  type CertificateSigningInfo,
} from '@/components/inspection/certificate-api';
import { certificateViewOf, checkStateOf, currentCertificateOf, type CheckState } from '@/components/inspection/certificate-view';
import { getExternalCompletion } from '@/lib/inspection-external-completion/external-completion-api';
import { practitionerChoiceOf } from '@/lib/case-detail/handover-practitioner';
import { externalDone, externalEntryKind, type ExternalLoad } from '@/lib/case-detail/handover-external';
import { contractTypeForCaseKind } from '@/lib/contract-types/case-kind';
import type { StatutoryCaseKind } from '@/lib/cases/case-kind';
import type { ContractType } from '@/lib/labels';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';
import { formatTaipei } from '@/lib/case-display';
import type { InspectionCertificateView } from '@/lib/inspection-certificates/types';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { InspectionKind } from '@/lib/labels/inspection-labels';
import { statusPresentation } from '@/lib/status-presentation';
import { copySignLink, SIGN_LINK_TEXT, type SignLinkOutcome } from '@/lib/sign-link/copy-sign-link';
import { ExternalCompletionEntry, ExternalCompletionRecordView } from './HandoverExternal';
import { PractitionerPicker, type PractitionerOptionsState } from './HandoverPractitioner';

// 已確認的點交紀錄下面的「點交證明」（#1040，R5、R9、R11）。租賃代管、包租、轉租案件才有（呼叫端判斷）。
// 產出、送簽、撤回與下載沿用 /api/cases/[id]/inspections/[id]/certificates；簽署順序（代管與轉租承租人先簽）由伺服器決定，畫面只寫「目前輪到誰」。
// 簽署中時有「取得〈姓名〉的簽署連結」：用共用模組 lib/sign-link/copy-sign-link，按下後複製、不顯示網址。
// 簽署前檢查（專任管理人員等）不通過時列出全部原因。
// 送簽前（#1100）：有席位可選時列出專任管理人員的選單，選的人帶進送簽前檢查與送簽；租賃代管案件的合約沒有專任管理人員，必須在這裡選。
// 退租點交另有「記錄點交證明在系統外完成」（R11 的第二條路徑），記錄後這一區只顯示記錄，不再有產出與送簽。

export interface HandoverCertificateProps {
  caseId: string;
  inspectionId: string;
  kind: InspectionKind;
  caseKind: string;
  caseState: string;
  canWrite: boolean;
  /** 點交資料裡的「證明在系統外完成」摘要（承租人與出租人也讀得到）。沒有記錄是 null。 */
  externalSummary?: CertificateExternalCompletionSummary | null;
  /** 重新讀取頁面（證明完成後案件可能進了結算中）。 */
  onChangedCase: () => void;
}

type Load = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; certificates: InspectionCertificateView[] };
type Busy = 'generate' | 'send' | 'void' | null;

function ConfirmDialog({ open, title, body, ok, cancel, busy, error, onClose, onConfirm }: { open: boolean; title: string; body: string; ok: string; cancel: string; busy: boolean; error: string | null; onClose: () => void; onConfirm: () => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{body}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="break-words text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancel}</AlertDialogCancel>
          <AlertDialogAction
            aria-busy={busy}
            disabled={busy}
            onClick={(e) => {
              // 失敗時視窗維持開啟並顯示原因，所以不讓 AlertDialogAction 自動關閉
              e.preventDefault();
              onConfirm();
            }}
          >
            {ok}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** 簽署進度：目前輪到誰、還有幾位。不顯示 email。 */
export function SigningProgress({ info }: { info: CertificateSigningInfo }) {
  if (!info.currentSigner) return <p className="text-sm text-muted-foreground">{CERTIFICATE_TEXT.signingDetail}</p>;
  return (
    <p className="break-words text-sm">
      目前輪到：{info.currentSigner.name}
      <span className="text-muted-foreground">，還有 {info.pendingCount} 位尚未簽署</span>
    </p>
  );
}

/** 「取得〈姓名〉的簽署連結」與回饋。回饋是一直在畫面上的即時區，失敗用 alert；任何情況都不顯示網址。 */
export function SignLinkRow({ name, busy, outcome, onGet }: { name: string; busy: boolean; outcome: SignLinkOutcome | null; onGet: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button size="sm" variant="outline" aria-disabled={busy} className="aria-disabled:pointer-events-none aria-disabled:opacity-50" onClick={busy ? undefined : onGet}>
          <Link2 aria-hidden />
          {SIGN_LINK_TEXT.button(name)}
        </Button>
      </div>
      <div role="status" className="break-words text-sm">
        {outcome?.kind === 'copied' && outcome.message}
      </div>
      {outcome?.kind === 'fetch_failed' && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{outcome.message}</AlertDescription>
        </Alert>
      )}
      {outcome?.kind === 'copy_blocked' && (
        <Alert variant="destructive">
          <AlertTitle className="break-words">{outcome.title}</AlertTitle>
          <AlertDescription className="break-words">{outcome.message}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <section aria-label={CERTIFICATE_TEXT.title} className="flex flex-col gap-3">
      <h4 className="flex min-h-9 items-center text-sm font-medium">{CERTIFICATE_TEXT.title}</h4>
      <div className="flex flex-col gap-3 border-t pt-3">{children}</div>
    </section>
  );
}

const contractTypeOf = (caseKind: string): ContractType => {
  try {
    return contractTypeForCaseKind(caseKind as StatutoryCaseKind);
  } catch {
    return 'lease';
  }
};

export default function HandoverCertificate({ caseId, inspectionId, kind, caseKind, caseState, canWrite, externalSummary = null, onChangedCase }: HandoverCertificateProps) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'send' | 'void' | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [check, setCheck] = useState<{ key: string; value: CheckState } | null>(null);
  const [optionsState, setOptionsState] = useState<{ certId: string; value: PractitionerOptionsState } | null>(null);
  const [assignments, setAssignments] = useState<{ certId: string; list: PractitionerAssignmentInput[] }>({ certId: '', list: [] });
  const [external, setExternal] = useState<ExternalLoad>(kind === 'move_out' ? { status: 'loading' } : { status: 'unavailable' });
  const [signing, setSigning] = useState<{ certId: string; info: CertificateSigningInfo | null } | null>(null);
  const [link, setLink] = useState<{ busy: boolean; outcome: SignLinkOutcome | null }>({ busy: false, outcome: null });

  const reload = useCallback(async () => {
    const result = await listCertificates(caseId, inspectionId);
    setLoad(result.ok ? { status: 'ready', certificates: result.data } : { status: 'unavailable' });
  }, [caseId, inspectionId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const current = load.status === 'ready' ? currentCertificateOf(load.certificates) : null;
  const generatedId = canWrite && current?.state === 'generated' ? current.id : null;
  const signingId = canWrite && current?.state === 'signing' ? current.id : null;

  // 專任管理人員的候選清單：每一列待送簽的證明讀一次
  useEffect(() => {
    if (!generatedId) return;
    let stale = false;
    void loadPractitionerOptions(caseId, inspectionId, generatedId).then((r) => {
      if (!stale) setOptionsState({ certId: generatedId, value: r.ok ? { status: 'ready', options: r.data } : { status: 'unavailable', message: r.message } });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, generatedId]);

  const list = generatedId && assignments.certId === generatedId ? assignments.list : [];
  const choice = practitionerChoiceOf(list);
  const choiceKey = choice ? JSON.stringify(choice) : '';
  const checkKey = generatedId ? `${generatedId}|${choiceKey}` : null;

  // 送簽前檢查：證明或人選改變時重跑。結果帶著它對應的 key，key 不符代表還在檢查
  useEffect(() => {
    if (!generatedId || !checkKey) return;
    let stale = false;
    void checkCertificate(caseId, inspectionId, generatedId, choiceKey ? JSON.parse(choiceKey) : null).then((r) => {
      if (!stale) setCheck({ key: checkKey, value: checkStateOf(r) });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, generatedId, choiceKey, checkKey]);

  // 證明在系統外完成：只有退租點交有。證明撤回或失效後能不能記錄會變，所以證明的狀態改變時重讀
  const currentKey = `${current?.id ?? ''}|${current?.state ?? ''}`;
  useEffect(() => {
    if (kind !== 'move_out' || load.status !== 'ready') return;
    let stale = false;
    void getExternalCompletion(caseId, inspectionId).then((r) => {
      if (!stale) setExternal(r.ok ? { status: 'ready', ...r.data } : { status: 'unavailable' });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, kind, load.status, currentKey]);

  useEffect(() => {
    if (!signingId) return;
    let stale = false;
    void getCertificateSigning(caseId, inspectionId, signingId).then((r) => {
      if (!stale) setSigning({ certId: signingId, info: r.ok ? r.data : null });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, signingId]);

  if (load.status === 'loading') return <Shell><p role="status" className="text-sm text-muted-foreground">{CERTIFICATE_TEXT.loading}</p></Shell>;
  if (load.status === 'unavailable') return <Shell><p className="text-sm text-muted-foreground">{CERTIFICATE_TEXT.unavailable}</p></Shell>;

  const checkNow: CheckState | undefined = checkKey && check?.key === checkKey ? check.value : undefined;
  const options: PractitionerOptionsState = generatedId && optionsState?.certId === generatedId ? optionsState.value : { status: 'loading' };
  const entryKind = canWrite ? externalEntryKind(external, externalSummary) : null;
  const recordedOutside = externalDone(external, externalSummary);
  const model = certificateViewOf({ certificate: current, kind, canWrite, caseState, check: checkNow });
  const signInfo = signingId && signing?.certId === signingId ? signing.info : null;
  const signerName = signInfo?.currentSigner?.name ?? null;

  const run = async (action: Exclude<Busy, null>, task: () => Promise<{ ok: true } | { ok: false; message: string }>, inDialog: boolean) => {
    setBusy(action);
    setFailure(null);
    setDialogError(null);
    const outcome = await task();
    setBusy(null);
    if (!outcome.ok) {
      if (inDialog) setDialogError(outcome.message);
      else setFailure(outcome.message);
      return;
    }
    setDialog(null);
    setLink({ busy: false, outcome: null });
    await reload();
    onChangedCase();
  };

  // 必須在點擊事件裡同步呼叫 copySignLink（Safari 的剪貼簿規則），所以呼叫前不得 await
  const onGetLink = () => {
    if (!signingId || link.busy) return;
    setLink({ busy: true, outcome: null });
    void copySignLink(async () => {
      const r = await getCertificateSignLink(caseId, inspectionId, signingId);
      return r.ok ? { ok: true, data: { name: r.data.name, signLink: r.data.signLink } } : { ok: false, message: r.message };
    }).then((outcome) => setLink({ busy: false, outcome }));
  };

  const actionOf = (id: string) => model.actions.find((a) => a.id === id);
  const generate = actionOf('generate') ?? actionOf('regenerate');
  const send = actionOf('send');
  const withdraw = actionOf('withdraw') ?? actionOf('discard');
  const preview = actionOf('preview');
  const download = actionOf('download');
  const reasons = checkNow?.status === 'blocked' ? checkNow.reasons : [];
  const reasonText = [send, generate].flatMap((a) => (a && a.disabledReason && a.disabledReason !== CERTIFICATE_TEXT.checkBlocked && a.disabledReason !== CERTIFICATE_TEXT.checkPending ? [`${a.label}：${a.disabledReason}`] : []));
  const voidIsWithdraw = current?.state === 'signing';

  // 已記錄證明在系統外完成：這一區只顯示記錄，不再有產出與送簽
  if (recordedOutside && current?.state !== 'completed') {
    return (
      <Shell>
        <ExternalCompletionRecordView caseId={caseId} inspectionId={inspectionId} record={external.status === 'ready' ? external.record : null} summary={externalSummary} />
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {model.state ? <Badge variant="outline">{statusPresentation('inspectionCertificate', model.state).label}</Badge> : <span className="text-muted-foreground">尚未產出</span>}
        {model.time && (
          <span className="text-muted-foreground">
            {model.time.label}：{formatTaipei(model.time.at)}
          </span>
        )}
      </div>
      <p className="break-words text-sm text-muted-foreground">{model.description}</p>
      {model.lapseText && (
        <p className="break-words text-sm">
          {CERTIFICATE_TEXT.lapseReasonLabel}：{model.lapseText}
        </p>
      )}
      {model.notIntact && (
        <Alert variant="destructive">
          <AlertTitle>{CERTIFICATE_TEXT.notIntactTitle}</AlertTitle>
          <AlertDescription>{CERTIFICATE_TEXT.notIntactDetail}</AlertDescription>
        </Alert>
      )}
      {reasons.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>{CERTIFICATE_TEXT.blockedTitle}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-5">
              {reasons.map((r, i) => (
                <li key={`${r.code}-${i}`} className="break-words">
                  {r.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {generatedId && <PractitionerPicker contractType={contractTypeOf(caseKind)} options={options} assignments={list} onChange={(next) => setAssignments({ certId: generatedId, list: next })} disabled={busy !== null} />}
      {current?.state === 'signing' && signInfo && <SigningProgress info={signInfo} />}
      {failure && (
        <p role="alert" className="break-words text-sm text-destructive">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {generate && (
          <Button size="sm" variant="outline" disabled={!generate.enabled || busy !== null} aria-busy={busy === 'generate'} onClick={() =>
              void run(
                'generate',
                async () => {
                  const r = await generateCertificate(caseId, inspectionId);
                  return r.ok ? { ok: true } : { ok: false, message: r.message };
                },
                false,
              )
            }>
            {generate.label}
          </Button>
        )}
        {send && (
          <Button size="sm" disabled={!send.enabled || busy !== null} onClick={() => setDialog('send')}>
            {send.label}
          </Button>
        )}
        {preview && current && (
          <Button size="sm" variant="outline" asChild>
            <a href={certificatePreviewUrl(caseId, inspectionId, current.id)} download>
              {preview.label}
            </a>
          </Button>
        )}
        {download?.enabled && current && (
          <Button size="sm" variant="outline" asChild>
            <a href={certificateSignedPdfUrl(caseId, inspectionId, current.id)} download>
              {download.label}
            </a>
          </Button>
        )}
        {withdraw && (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setDialog('void')}>
            {withdraw.label}
          </Button>
        )}
      </div>
      {reasonText.map((t) => (
        <p key={t} className="break-words text-sm text-muted-foreground">
          {t}
        </p>
      ))}
      {signingId && signerName && <SignLinkRow name={signerName} busy={link.busy} outcome={link.outcome} onGet={onGetLink} />}
      {kind === 'move_out' && canWrite && external.status === 'unavailable' && <p className="break-words text-sm text-muted-foreground">讀不到「證明在系統外完成」的狀態，目前無法記錄。請重新整理頁面。</p>}
      {entryKind && (
        <ExternalCompletionEntry
          kind={entryKind}
          caseId={caseId}
          inspectionId={inspectionId}
          onRecorded={(record) => {
            setExternal({ status: 'ready', record, canRecord: false, blocker: 'wrong_state' });
            onChangedCase();
          }}
        />
      )}

      <ConfirmDialog
        open={dialog === 'send'}
        title={CERTIFICATE_TEXT.sendConfirmTitle}
        body={CERTIFICATE_TEXT.sendConfirmBody}
        ok={CERTIFICATE_TEXT.sendConfirmOk}
        cancel={CERTIFICATE_TEXT.keep}
        busy={busy === 'send'}
        error={dialogError}
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onConfirm={() =>
          void run(
            'send',
            async () => {
              if (!current) return { ok: false, message: CERTIFICATE_TEXT.genericError };
              const r = await sendCertificate(caseId, inspectionId, current.id, choice);
              if (r.ok) return { ok: true };
              // 伺服器的檢查不通過：把全部原因放進上方的清單，視窗只寫一句
              if (r.reasons.length > 0 && checkKey) setCheck({ key: checkKey, value: { status: 'blocked', reasons: r.reasons } });
              return { ok: false, message: r.reasons.length > 0 ? CERTIFICATE_TEXT.checkBlocked : r.message };
            },
            true,
          )
        }
      />
      <ConfirmDialog
        open={dialog === 'void'}
        title={voidIsWithdraw ? CERTIFICATE_TEXT.withdrawConfirmTitle : CERTIFICATE_TEXT.discardConfirmTitle}
        body={voidIsWithdraw ? CERTIFICATE_TEXT.withdrawConfirmBody : CERTIFICATE_TEXT.discardConfirmBody}
        ok={voidIsWithdraw ? CERTIFICATE_TEXT.withdrawConfirmOk : CERTIFICATE_TEXT.discardConfirmOk}
        cancel={CERTIFICATE_TEXT.keep}
        busy={busy === 'void'}
        error={dialogError}
        onClose={() => {
          setDialog(null);
          setDialogError(null);
        }}
        onConfirm={() =>
          void run(
            'void',
            async () => {
              if (!current) return { ok: false, message: CERTIFICATE_TEXT.genericError };
              const r = await voidCertificate(caseId, inspectionId, current.id);
              return r.ok ? { ok: true } : { ok: false, message: r.message };
            },
            true,
          )
        }
      />
    </Shell>
  );
}
