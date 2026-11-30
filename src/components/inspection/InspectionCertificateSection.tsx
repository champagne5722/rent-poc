'use client';

import { useCallback, useEffect, useState } from 'react';
import { App as AntApp, Alert, Button, Flex, Typography } from 'antd';
import StatusTag from '@/components/StatusTag';
import { formatTaipei } from '@/lib/case-display';
import type { StatutoryCaseKind } from '@/lib/cases/case-kind';
import { contractTypeForCaseKind } from '@/lib/contract-types/case-kind';
import type { InspectionCertificateView } from '@/lib/inspection-certificates/types';
import type { ContractType } from '@/lib/labels';
import type { CertificateExternalCompletionSummary } from '@/lib/inspection-records/types';
import { CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { InspectionKind } from '@/lib/labels/inspection-labels';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import {
  certificatePreviewUrl,
  certificateSignedPdfUrl,
  checkCertificate,
  generateCertificate,
  listCertificates,
  loadPractitionerOptions,
  sendCertificate,
  voidCertificate,
} from './certificate-api';
import { certificateViewOf, checkStateOf, currentCertificateOf, practitionerChoiceOf, type CertificateAction, type CheckState } from './certificate-view';
import CertificateSendPanel, { type OptionsState } from './CertificateSendPanel';
import { CertificateSigningAidView, useCertificateSigningAid, type CertificateSigningAidState } from './CertificateSigningAid';
import ConfirmButton from './ConfirmButton';
import type { ConfirmResult } from './confirm-outcome';
import { ExternalCompletionEntry, ExternalCompletionView, externalCompletionDone, externalCompletionEntryKind, useExternalCompletion, type ExternalCompletionState } from './ExternalCompletion';
import styles from './inspection.module.css';

// 案件詳情的「點交證明」區塊（MIL-138 畫面段）。放在已確認的點交紀錄下方，入住點交與退租點交各一個。
// 顯示條件在 InspectionReadView：點交紀錄已完成（confirmed），而且案件有點交證明（租賃代管、包租、轉租）。租賃自管案件不渲染。
// 自己讀 /api/cases/[id]/inspections/[inspectionId]/certificates，不經 case-detail-load。
// 證明完成、案件進入結算中或結案之後，區塊仍然顯示完成的狀態與下載。
// 退租點交另有「證明在系統外完成」（MIL-254 畫面段）：入口放在按鈕列下方，記錄之後這個區塊只顯示記錄，不再有產出與送簽。
// 簽署中而且能寫入時，按鈕列下方有「取得簽署連結」（mock 模式是模擬簽署按鈕），行為與合約頁相同（MIL-267）。
// 分兩層：InspectionCertificateSection 管網路與狀態，InspectionCertificateSectionBody 只畫畫面，方便測試。

export interface InspectionCertificateSectionProps {
  caseId: string;
  inspectionId: string;
  kind: InspectionKind;
  caseKind: string;
  caseState: string;
  /** 使用者能寫入：呼叫端的 canWrite 與伺服器回的 canWrite 都成立。 */
  canWrite: boolean;
  /** 點交資料裡的「證明在系統外完成」摘要（承租人與出租人也讀得到）。不傳或 null 代表沒有記錄。 */
  externalSummary?: CertificateExternalCompletionSummary | null;
}

export type CertificateLoad = { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; certificates: InspectionCertificateView[] };
export type CertificateBusy = 'generate' | 'send' | 'void' | null;

export interface CertificateSectionActions {
  onGenerate: () => unknown;
  /** 送簽與作廢在確認視窗內執行。回 false 代表失敗，視窗維持開啟並顯示 dialogFailure。 */
  onSend: () => ConfirmResult | Promise<ConfirmResult>;
  onVoid: () => ConfirmResult | Promise<ConfirmResult>;
  onDismissFailure: () => void;
}

/** 尚未送簽時才有。送簽前要確認的事。 */
export interface CertificateSendState {
  options: OptionsState;
  assignments: readonly PractitionerAssignmentInput[];
  onAssignmentsChange: (next: PractitionerAssignmentInput[]) => void;
  check: CheckState;
  onRecheck: () => void;
}

const contractTypeOf = (caseKind: string): ContractType => {
  try {
    return contractTypeForCaseKind(caseKind as StatutoryCaseKind);
  } catch {
    return 'lease';
  }
};

export default function InspectionCertificateSection(props: InspectionCertificateSectionProps) {
  const { caseId, inspectionId, canWrite } = props;
  const { message } = AntApp.useApp();
  const [load, setLoad] = useState<CertificateLoad>({ status: 'loading' });
  const [busy, setBusy] = useState<CertificateBusy>(null);
  // 產出失敗顯示在頁面上。送簽與作廢失敗顯示在它們的確認視窗內，兩處不重複
  const [failure, setFailure] = useState<string | null>(null);
  const [dialogFailure, setDialogFailure] = useState<string | null>(null);
  const [assignments, setAssignments] = useState<{ certId: string; list: PractitionerAssignmentInput[] }>({ certId: '', list: [] });
  const [optionsState, setOptionsState] = useState<{ certId: string; value: OptionsState } | null>(null);
  const [checkResult, setCheckResult] = useState<{ key: string; value: CheckState } | null>(null);
  const [recheck, setRecheck] = useState(0);

  const reload = useCallback(async () => {
    const result = await listCertificates(caseId, inspectionId);
    setLoad(result.ok ? { status: 'ready', certificates: result.data } : { status: 'unavailable' });
  }, [caseId, inspectionId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 載入資料後設定狀態是這個元件的用途
    void reload();
  }, [reload]);

  const current = load.status === 'ready' ? currentCertificateOf(load.certificates) : null;
  // 證明在系統外完成：只有退租點交有。證明撤回或失效後，能不能記錄會變，所以證明的狀態改變時重讀
  const external = useExternalCompletion(caseId, inspectionId, props.kind === 'move_out', `${current?.id ?? ''}|${current?.state ?? ''}`, props.externalSummary ?? null);
  const awaitingSend = canWrite && current?.state === 'generated';
  const certId = awaitingSend && current ? current.id : null;
  const signingAid = useCertificateSigningAid(caseId, inspectionId, current, canWrite, reload);

  // 專任管理人員的候選清單：每一列待送簽的證明讀一次
  useEffect(() => {
    if (!certId) return;
    let stale = false;
    void loadPractitionerOptions(caseId, inspectionId, certId).then((result) => {
      if (stale) return;
      setOptionsState({ certId, value: result.ok ? { status: 'ready', options: result.data } : { status: 'unavailable', message: result.message } });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, certId]);

  const list = assignments.certId === certId ? assignments.list : [];
  const choice = practitionerChoiceOf(list);
  const choiceKey = choice ? JSON.stringify(choice) : '';
  const checkKey = certId ? `${certId}|${choiceKey}|${recheck}` : null;

  // 送簽前檢查：證明、人選或重新檢查改變時重跑。結果帶著它對應的 key，key 不符代表還在檢查
  useEffect(() => {
    if (!certId || !checkKey) return;
    let stale = false;
    const picked = choiceKey ? JSON.parse(choiceKey) : null;
    void checkCertificate(caseId, inspectionId, certId, picked).then((result) => {
      if (!stale) setCheckResult({ key: checkKey, value: checkStateOf(result) });
    });
    return () => {
      stale = true;
    };
  }, [caseId, inspectionId, certId, choiceKey, checkKey]);

  const run = async (action: Exclude<CertificateBusy, null>, task: () => Promise<{ ok: true; text: string } | { ok: false; message: string }>): Promise<boolean> => {
    setBusy(action);
    setFailure(null);
    setDialogFailure(null);
    try {
      const outcome = await task();
      if (outcome.ok) {
        message.success(outcome.text);
        await reload();
        return true;
      }
      if (action === 'generate') setFailure(outcome.message);
      else setDialogFailure(outcome.message);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const send: CertificateSendState | null = certId
    ? {
        options: optionsState?.certId === certId ? optionsState.value : { status: 'loading' },
        assignments: list,
        onAssignmentsChange: (next) => setAssignments({ certId, list: next }),
        check: checkResult?.key === checkKey ? checkResult.value : { status: 'checking' },
        onRecheck: () => setRecheck((n) => n + 1),
      }
    : null;

  const actions: CertificateSectionActions = {
    onGenerate: () =>
      run('generate', async () => {
        const result = await generateCertificate(caseId, inspectionId);
        return result.ok ? { ok: true, text: CERTIFICATE_TEXT.generateDone } : { ok: false, message: result.message };
      }),
    onSend: () =>
      run('send', async () => {
        if (!current) return { ok: false, message: CERTIFICATE_TEXT.genericError };
        const result = await sendCertificate(caseId, inspectionId, current.id, choice);
        if (result.ok) return { ok: true, text: result.data.mock ? CERTIFICATE_TEXT.sendDoneMock : CERTIFICATE_TEXT.sendDone };
        // 伺服器的檢查不通過：把全部原因放進檢查結果，不另外寫一則錯誤
        if (result.reasons.length > 0 && checkKey) setCheckResult({ key: checkKey, value: { status: 'blocked', reasons: result.reasons } });
        return { ok: false, message: result.reasons.length > 0 ? CERTIFICATE_TEXT.checkBlocked : result.message };
      }),
    onVoid: () =>
      run('void', async () => {
        if (!current) return { ok: false, message: CERTIFICATE_TEXT.genericError };
        const wasSigning = current.state === 'signing';
        const result = await voidCertificate(caseId, inspectionId, current.id);
        return result.ok ? { ok: true, text: wasSigning ? CERTIFICATE_TEXT.withdrawDone : CERTIFICATE_TEXT.discardDone } : { ok: false, message: result.message };
      }),
    onDismissFailure: () => setFailure(null),
  };

  return <InspectionCertificateSectionBody {...props} load={load} busy={busy} failure={failure} dialogFailure={dialogFailure} send={send} actions={actions} external={external} signingAid={signingAid} />;
}

export interface InspectionCertificateSectionBodyProps extends InspectionCertificateSectionProps {
  load: CertificateLoad;
  busy: CertificateBusy;
  failure: string | null;
  /** 送簽與作廢的失敗原因，顯示在確認視窗內。 */
  dialogFailure?: string | null;
  send: CertificateSendState | null;
  actions: CertificateSectionActions;
  /** 證明在系統外完成的狀態。不傳時區塊的行為與沒有這個功能時相同。 */
  external?: ExternalCompletionState;
  /** 簽署中的取得簽署連結與模擬簽署。不傳或 null 時不顯示。 */
  signingAid?: CertificateSigningAidState | null;
}

/** 區塊的畫面。不碰網路，讀到什麼就畫什麼，方便測試。 */
export function InspectionCertificateSectionBody({ caseId, inspectionId, kind, caseKind, caseState, canWrite, load, busy, failure, dialogFailure = null, send, actions, external, signingAid = null }: InspectionCertificateSectionBodyProps) {
  const headingId = `certificate-${inspectionId}-title`;
  const heading = (
    <h3 id={headingId} className="type-section-title">
      {CERTIFICATE_TEXT.title}
    </h3>
  );

  // 已記錄證明在系統外完成：只顯示記錄。這筆點交不能再產生線上的證明
  if (external && externalCompletionDone(external)) {
    return (
      <section aria-labelledby={headingId} className={styles.certificate}>
        {heading}
        <ExternalCompletionView caseId={caseId} inspectionId={inspectionId} record={external.load.status === 'ready' ? external.load.record : null} summary={external.summary} />
      </section>
    );
  }

  if (load.status !== 'ready') {
    return (
      <section aria-labelledby={headingId} className={styles.certificate}>
        {heading}
        {load.status === 'loading' ? <progress aria-label={CERTIFICATE_TEXT.loading} /> : <Alert type="info" showIcon title={CERTIFICATE_TEXT.unavailable} />}
      </section>
    );
  }

  const certificate = currentCertificateOf(load.certificates);
  const model = certificateViewOf({ certificate, kind, canWrite, caseState, check: send?.check });
  const showSend = send !== null && certificate?.state === 'generated' && !model.notIntact;
  // 檢查中與有原因清單時，上方已經看得到狀況，不重複寫在按鈕旁
  const entryKind = kind === 'move_out' ? externalCompletionEntryKind(external) : null;
  const reasons = model.actions.filter((a) => a.disabledReason && a.disabledReason !== CERTIFICATE_TEXT.checkPending && a.disabledReason !== CERTIFICATE_TEXT.checkBlocked);

  return (
    <section aria-labelledby={headingId} className={styles.certificate}>
      {heading}
      <Flex vertical gap="small">
        <Flex align="center" gap="small" wrap>
          {model.state && <StatusTag kind="inspectionCertificate" value={model.state} />}
          {model.time && (
            <Typography.Text type="secondary">
              {model.time.label}：{formatTaipei(model.time.at)}
            </Typography.Text>
          )}
        </Flex>
        <Typography.Text type="secondary">{model.description}</Typography.Text>
        {model.lapseText && (
          <Typography.Text>
            {CERTIFICATE_TEXT.lapseReasonLabel}：{model.lapseText}
          </Typography.Text>
        )}
      </Flex>
      {model.notIntact && <Alert type="error" showIcon title={CERTIFICATE_TEXT.notIntactTitle} description={CERTIFICATE_TEXT.notIntactDetail} />}
      {showSend && (
        <CertificateSendPanel
          contractType={contractTypeOf(caseKind)}
          options={send.options}
          assignments={send.assignments}
          onAssignmentsChange={send.onAssignmentsChange}
          check={send.check}
          onRecheck={send.onRecheck}
          disabled={busy !== null}
        />
      )}
      {failure && <Alert type="error" showIcon title={failure} closable onClose={actions.onDismissFailure} />}
      {model.actions.length > 0 && (
        <Flex wrap align="center" gap="small">
          {model.actions.map((item) => (
            <CertificateActionButton key={item.id} action={item} busy={busy} caseId={caseId} inspectionId={inspectionId} certificateId={certificate?.id ?? null} actions={actions} dialogFailure={dialogFailure} />
          ))}
        </Flex>
      )}
      {signingAid && canWrite && certificate?.state === 'signing' && <CertificateSigningAidView state={signingAid} contractType={contractTypeOf(caseKind)} />}
      {reasons.map((a) => (
        <Typography.Text key={a.id} type="secondary" className={styles.certificateReason}>
          {a.label}：{a.disabledReason}
        </Typography.Text>
      ))}
      {entryKind && external && <ExternalCompletionEntry kind={entryKind} submit={external.submit} today={external.today} />}
    </section>
  );
}

interface ActionButtonProps {
  action: CertificateAction;
  busy: CertificateBusy;
  caseId: string;
  inspectionId: string;
  certificateId: string | null;
  actions: CertificateSectionActions;
  dialogFailure: string | null;
}

function CertificateActionButton({ action, busy, caseId, inspectionId, certificateId, actions, dialogFailure }: ActionButtonProps) {
  const disabled = !action.enabled || (busy !== null && busy !== actionBusy(action.id));
  switch (action.id) {
    case 'generate':
    case 'regenerate':
      return (
        <Button type="primary" disabled={disabled} loading={busy === 'generate'} onClick={() => void actions.onGenerate()}>
          {action.label}
        </Button>
      );
    case 'send':
      return (
        <ConfirmButton
          type="primary"
          label={action.label}
          title={CERTIFICATE_TEXT.sendConfirmTitle}
          body={CERTIFICATE_TEXT.sendConfirmBody}
          okText={CERTIFICATE_TEXT.sendConfirmOk}
          cancelText={CERTIFICATE_TEXT.keep}
          loading={busy === 'send'}
          error={dialogFailure}
          disabled={disabled}
          onConfirm={actions.onSend}
        />
      );
    case 'discard':
    case 'withdraw': {
      const withdraw = action.id === 'withdraw';
      return (
        <ConfirmButton
          label={action.label}
          title={withdraw ? CERTIFICATE_TEXT.withdrawConfirmTitle : CERTIFICATE_TEXT.discardConfirmTitle}
          body={withdraw ? CERTIFICATE_TEXT.withdrawConfirmBody : CERTIFICATE_TEXT.discardConfirmBody}
          okText={withdraw ? CERTIFICATE_TEXT.withdrawConfirmOk : CERTIFICATE_TEXT.discardConfirmOk}
          cancelText={CERTIFICATE_TEXT.keep}
          loading={busy === 'void'}
          error={dialogFailure}
          disabled={disabled}
          danger
          onConfirm={actions.onVoid}
        />
      );
    }
    case 'preview':
    case 'download': {
      if (!certificateId) return null;
      const href = action.id === 'preview' ? certificatePreviewUrl(caseId, inspectionId, certificateId) : certificateSignedPdfUrl(caseId, inspectionId, certificateId);
      return action.enabled ? (
        <Button href={href} download type={action.id === 'download' ? 'primary' : undefined}>
          {action.label}
        </Button>
      ) : (
        <Button disabled type={action.id === 'download' ? 'primary' : undefined}>
          {action.label}
        </Button>
      );
    }
  }
}

/** 這個按鈕自己正在做的事，其他按鈕在這段時間停用。 */
function actionBusy(id: CertificateAction['id']): CertificateBusy {
  switch (id) {
    case 'generate':
    case 'regenerate':
      return 'generate';
    case 'send':
      return 'send';
    case 'discard':
    case 'withdraw':
      return 'void';
    default:
      return null;
  }
}
