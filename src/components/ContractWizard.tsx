'use client';

// 建約 wizard（規格 §7）：四步分頁流程，草稿的編輯體驗一律在這裡。
// 檢核與步驟推導的純邏輯在 src/lib/contract-wizard.ts，本檔只負責蒐集輸入、呼叫 API 與畫畫面。
// 合約類型專屬的畫面（第①步物件與範本、第②步欄位、確認頁摘要）由 src/components/contract-wizard 依
// 合約類型提供（MIL-73），本檔只管步驟、儲存、簽署區與送簽，不判斷合約類型。
// 首屏資料由 server component 載入（src/lib/contract-wizard-load.ts，MIL-176），這裡不在掛載時打 API。
// 版型（固定的步驟條與按鈕列、草稿儲存狀態、整體錯誤）在 contract-wizard/WizardFrame。欄位錯誤顯示在欄位旁，整體錯誤用頁內 Alert。

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Form, Space, Tag, Typography } from 'antd';
import { CheckCircleOutlined, CloseCircleOutlined, LeftOutlined, RightOutlined, SendOutlined } from '@ant-design/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Contract, ContractFields, ContractPartyRole, ContractRoutingConditions, SignatureField } from '@/lib/types';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { PdfPageMap } from '@/lib/pdf-layout';
import SignatureFieldEditor from '@/components/SignatureFieldEditor';
import RoutingConditionsPanel from '@/components/RoutingConditionsPanel';
import PractitionerAssignmentPanel, { type PartySignerPick } from '@/components/PractitionerAssignmentPanel';
import { isSplitFieldsUi, wizardUiFor, type WizardTypeUi } from '@/components/contract-wizard';
import ContractNotice from '@/components/ContractNotice';
import { SEND_BLOCK_TITLE, SendReasonList, confirmNoticeItems } from '@/components/contract-wizard/confirm-notices';
import WizardFrame, { DRAFT_STATE_TEXT, type DraftState } from '@/components/contract-wizard/WizardFrame';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import { contractWizardChecks, contractWizardFacts, contractWizardSteps } from '@/lib/workspace-aside';
import CoOwnerConsentNotice, { CO_OWNER_CONSENT_NOTICE_ID } from '@/components/ownership/CoOwnerConsentNotice';
import { consentNoticeOfReasons, isCoOwnerConsentReason, type ConsentNotice, type ConsentReasonShape } from '@/lib/ownership/consent-notice';
import type { PractitionerPayload } from '@/lib/practitioner-assignment/payload';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import { entityPartyRoles } from '@/lib/practitioner-assignment/seats';
import {
  DEFAULT_ROUTING,
  countFieldsBySeat,
  evaluateRouting,
  seatOfField,
  seatViewsMissingStatusAnnex,
  signerChainLabels,
  type SeatView,
} from '@/lib/signature-routing';
import { contractTypeDefinition } from '@/lib/contract-types';
import { shortUlid } from '@/lib/pg/ulid';
import { signerRoleTitle, type ContractType, type PartyLabels } from '@/lib/labels';
import {
  applyPartySigner,
  applyRoutingChange,
  isFieldsStepKey,
  checkSignatureFields,
  isPartiesOnly,
  nextStepBlockReason,
  pruneAssignments,
  resumeStepIndex,
  sendBlockReasons,
  signingSequenceNotice,
  signingSequenceTitle,
  stepStatuses,
  wizardStepKey,
  wizardStepsFor,
} from '@/lib/contract-wizard';
import { mandatorContactRequiredNotice, mandatorEmailOf } from '@/lib/labels/management-wizard-labels';
import { reviewDeliveryState, reviewSendFailureText, withoutReviewReasons } from '@/lib/labels/review-period-labels';
import ReviewDeliverySection, { type ReviewDeliveryValue } from '@/components/review-delivery/ReviewDeliverySection';
import { readReviewDelivery } from '@/components/review-delivery/review-delivery-api';
import SigningMethodPicker from '@/components/paper-signing/SigningMethodPicker';
import PaperPrintGuide from '@/components/paper-signing/PaperPrintGuide';
import { SIGNING_METHOD_TEXT, type SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import { MANDATOR_CONTACT_REQUIRED_CODE } from '@/lib/management-send-missing';
import styles from './ContractWizard.module.css';

function CheckLine({ ok, text }: { ok: boolean; text: string }) {
  return (
    <Typography.Text type={ok ? 'success' : 'danger'}>
      <Space size="small">
        {ok ? <CheckCircleOutlined aria-label="已完成" /> : <CloseCircleOutlined aria-label="未完成" />}
        {text}
      </Space>
    </Typography.Text>
  );
}

/**
 * 簽署區檢核：每個簽署席位至少一框，並列出每一框的簽署方與頁碼。
 * 兩方簽署序列（沒有執業人員）沿用原本的檢核文字，自管租賃合約的畫面不變。
 */
export function SignatureChecklist({
  fields,
  signatureFields,
  labels,
  contractType,
  withDetail,
  pages,
}: {
  fields: ContractFields;
  signatureFields: SignatureField[];
  labels: PartyLabels;
  contractType: ContractType;
  withDetail?: boolean;
  /** 簽署區編輯器回報的頁面地圖。有現況確認附件頁時，另列附件頁的簽名框。 */
  pages?: PdfPageMap | null;
}) {
  const evaluation = evaluateRouting(fields.routing, contractType);
  if (evaluation.ok && !isPartiesOnly(evaluation.seats)) {
    return <SeatChecklist seats={evaluation.seats} signatureFields={signatureFields} contractType={contractType} withDetail={withDetail} pages={pages} />;
  }
  const check = checkSignatureFields(signatureFields);
  return (
    <Flex vertical gap="small">
      <Flex vertical gap={4}>
        <CheckLine ok={check.party_a > 0} text={`${labels.partyA}簽名框 ${check.party_a} 個`} />
        <CheckLine ok={check.party_b > 0} text={`${labels.partyB}簽名框 ${check.party_b} 個`} />
      </Flex>
      {withDetail && signatureFields.length > 0 && (
        <Flex wrap gap={4} className={styles.chips}>
          {signatureFields.map((f) => (
            <Tag key={f.id}>
              {signerRoleTitle(f.signer, contractType)}・第 {f.page + 1} 頁
            </Tag>
          ))}
        </Flex>
      )}
    </Flex>
  );
}

/** 有執業人員的簽署序列：依簽署順序列出每個席位的簽名框數。 */
function SeatChecklist({
  seats,
  signatureFields,
  contractType,
  withDetail,
  pages,
}: {
  seats: readonly SeatView[];
  signatureFields: SignatureField[];
  contractType: ContractType;
  withDetail?: boolean;
  pages?: PdfPageMap | null;
}) {
  const annexPage = pages?.statusAnnexPage ?? null;
  return (
    <Flex vertical gap="small">
      <Flex vertical gap={4}>
        {countFieldsBySeat(signatureFields, seats).map(({ seat, count }) => (
          <CheckLine key={seat.ruleId} ok={count > 0} text={`${seat.areaLabel}簽名框 ${count} 個`} />
        ))}
        {annexPage !== null &&
          seats
            .filter((seat) => seat.requiresStatusAnnex)
            .map((seat) => {
              const count = signatureFields.filter((f) => f.page === annexPage && seatOfField(f, seats)?.ruleId === seat.ruleId).length;
              return <CheckLine key={`annex-${seat.ruleId}`} ok={count > 0} text={`現況確認附件頁：${seat.areaLabel}簽名框 ${count} 個`} />;
            })}
      </Flex>
      {withDetail && signatureFields.length > 0 && (
        <Flex wrap gap={4} className={styles.chips}>
          {signatureFields.map((f) => (
            <Tag key={f.id}>
              {seatOfField(f, seats)?.areaLabel ?? signerRoleTitle(f.signer, contractType)}・第 {f.page + 1} 頁
            </Tag>
          ))}
        </Flex>
      )}
    </Flex>
  );
}

/**
 * 確認頁的送簽阻擋：把伺服器回的送簽原因分成「共有人同意」與其他。
 * 共有人同意的原因由專屬說明顯示，不放進一般的原因清單；它不論簽署序列是否只有雙方，都擋下送簽。
 * 其他原因沿用原本的行為：兩方序列不在確認頁列出。
 */
export function splitServerSendReasons(reasons: readonly ConsentReasonShape[]): { consentNotice: ConsentNotice | null; otherMessages: string[] } {
  return {
    consentNotice: consentNoticeOfReasons(reasons),
    otherMessages: reasons.filter((r) => !isCoOwnerConsentReason(r)).map((r) => r.message),
  };
}

/** 確認頁頂端的阻擋說明：共有人同意的說明在上，其他原因的清單在下。 */
export function SendBlockNotices({ consentNotice, sendReasons }: { consentNotice: ConsentNotice | null; sendReasons: string[] }) {
  return (
    <>
      {consentNotice && <CoOwnerConsentNotice notice={consentNotice} />}
      {sendReasons.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={SEND_BLOCK_TITLE}
          description={<SendReasonList reasons={sendReasons} />}
        />
      )}
    </>
  );
}

/** 確認送簽按鈕。共有人同意沒達標時停用，並用 aria-describedby 連到說明。 */
export function ConfirmSendButton({
  consentNotice,
  blocked,
  loading,
  onClick,
  reviewNoticeId,
}: {
  consentNotice: ConsentNotice | null;
  blocked: boolean;
  loading: boolean;
  onClick: () => void;
  /** 審閱期擋住送簽時，審閱期說明的 id。按鈕用 aria-describedby 連到它（MIL-242）。 */
  reviewNoticeId?: string | null;
}) {
  return (
    <Button
      type="primary"
      icon={<SendOutlined />}
      loading={loading}
      disabled={blocked || consentNotice !== null}
      aria-describedby={consentNotice ? CO_OWNER_CONSENT_NOTICE_ID : (reviewNoticeId ?? undefined)}
      onClick={onClick}
    >
      確認送簽
    </Button>
  );
}

/** 精靈的首屏資料，由 server component 載入（src/lib/contract-wizard-load.ts）。 */
export interface ContractWizardInitial {
  contract: Contract;
  /** 委託標的清單。沒有清單的合約類型是 null。 */
  mandateItems: MandateItem[] | null;
  /** 指派資料。分流條件無效時是 null。 */
  practitioners: PractitionerPayload | null;
  /** 伺服器鎖住的當事人角色（MIL-212 畫面段甲）。這幾方的姓名與 Email 欄位停用。 */
  lockedPartyRoles: ContractPartyRole[];
}

/**
 * 清單每列的委託範圍由欄位推導（MIL-212 畫面段甲）：載入、檢核、存檔與顯示都先經過這裡，畫面不讓逐列勾選。
 * 合約類型畫面沒有定義推導時，清單原樣使用。
 */
function deriveMandateItems(ui: WizardTypeUi | null, items: MandateItem[] | null, fields: ContractFields): MandateItem[] | null {
  return items && ui?.mandateItemsFor ? ui.mandateItemsFor(fields, items) : items;
}

/** 版型：classic 是原本的步驟條版型，next 是工作區加資訊區（#784，網址帶 ?ui=next 時試用）。 */
export type ContractWizardLayout = 'classic' | 'next';

function ContractWizardInner({ initial, layout = 'classic' }: { initial: ContractWizardInitial; layout?: ContractWizardLayout }) {
  const { message } = AntApp.useApp();
  const router = useRouter();
  const { contract } = initial;
  // 合約類型專屬的畫面（MIL-73）。沒有畫面的合約類型說明尚未支援
  const ui = wizardUiFor(contract.contract_type);
  // 中斷後續作：落在第一個還沒完成的步驟（規格 §7 草稿保全）。委託標的清單存在子表，續作要落在哪一步取決於清單是否齊全
  const [step, setStep] = useState(() => {
    const resumeItems = deriveMandateItems(ui, initial.mandateItems, contract.fields);
    return resumeStepIndex(contract, resumeItems ? { mandateItems: resumeItems } : undefined);
  });
  const [fields, setFields] = useState<ContractFields>(contract.fields);
  const [sigFields, setSigFields] = useState<SignatureField[]>(contract.signature_fields);
  const [pdfVersion, setPdfVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  // 送簽方式（MIL-250）。預設線上，選紙本時送簽的請求帶 method: 'paper'
  // 新版型（#785）在第 1 步選，存在草稿，續作時沿用；舊版型照舊在最後一步選，每次從線上開始
  const [signingMethod, setSigningMethod] = useState<SigningMethodChoice>(layout === 'next' ? (contract.signing_method ?? 'online') : 'online');
  const methodFirst = layout === 'next';
  // 整體錯誤（頁內 Alert）：擋下一步的原因、儲存與送簽失敗。欄位錯誤由表單顯示在欄位旁
  const [stepError, setStepError] = useState<string | null>(null);
  // 草稿的儲存狀態：載入時伺服端已有這份草稿；改了還沒存是 dirty，上一次儲存失敗是 saveFailed
  const [dirty, setDirty] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  // 執業人員的指派（MIL-69）。草稿中可能只選了一半，存檔時只送選完的
  const [assignments, setAssignments] = useState<PractitionerAssignmentInput[]>(initial.practitioners?.assignments ?? []);
  const [practitionerData, setPractitionerData] = useState<PractitionerPayload | null>(initial.practitioners);
  // 委託標的清單（MIL-74）。只有委託管理合約有
  const [mandateItems, setMandateItems] = useState<MandateItem[] | null>(initial.mandateItems);
  // 簽署區編輯器讀 PDF 後回報的頁面地圖（MIL-71）：附件頁在哪一頁。沒開過編輯器時是 null
  const [pageMap, setPageMap] = useState<PdfPageMap | null>(null);
  // 交付契約全文的日期（MIL-242）。內容改動後伺服端會清空，所以每次存檔後都重讀
  const [review, setReview] = useState<ReviewDeliveryValue>({
    deliveredOn: contract.review_delivered_on ?? null,
    deliveredAt: contract.review_delivered_at ?? null,
  });
  const [reviewCleared, setReviewCleared] = useState(false);
  const reviewOnRef = useRef<string | null>(contract.review_delivered_on ?? null);
  const reviewStatusId = useId();
  const [form] = Form.useForm();
  const formSeeded = useRef(false);
  // 表單只在填欄位的步驟掛載。其他步驟存檔時，伺服端補好的欄位先記在這裡，下次進填欄位的步驟再填入表單（不在表單掛載前呼叫它）
  const seedFields = useRef(contract.fields);
  const formMounted = useRef(false);

  const applyReview = useCallback((next: ReviewDeliveryValue) => {
    reviewOnRef.current = next.deliveredOn;
    setReview(next);
    if (next.deliveredOn) setReviewCleared(false);
  }, []);

  // 存檔或送簽失敗之後，重讀伺服端的交付日。原本有、現在沒有，代表內容改動讓它被清空
  const syncReview = useCallback(async () => {
    const latest = await readReviewDelivery(contract.id);
    if (!latest) return;
    if (reviewOnRef.current && !latest.deliveredOn) setReviewCleared(true);
    applyReview(latest);
  }, [contract.id, applyReview]);

  // 填欄位的步驟：租賃類是「填寫欄位」，委託管理是「雙方與期間」與「委託內容」（#261）
  const stepKey = wizardStepKey(contract.contract_type, step);
  const isFieldsStep = isFieldsStepKey(stepKey);
  useLayoutEffect(() => {
    formMounted.current = isFieldsStep;
  }, [isFieldsStep]);
  // 欄位表單第一次出現時填入草稿的值。表單掛上之後才填，所以放在 layout effect，不會閃一下空白
  useLayoutEffect(() => {
    if (!isFieldsStep || formSeeded.current || !ui) return;
    formSeeded.current = true;
    form.setFieldsValue(ui.formValuesOf(seedFields.current));
  }, [isFieldsStep, ui, form, contract.fields]);

  // 指派選項與送簽前檢查依已存的草稿計算，所以存檔後要重讀。這是操作後的更新，首屏資料由 server component 載入
  const loadPractitioners = useCallback(
    async (syncAssignments: boolean) => {
      const res = await fetch(`/api/contracts/${contract.id}/practitioners`);
      if (!res.ok) return;
      const { data } = (await res.json()) as { data: PractitionerPayload };
      setPractitionerData(data);
      if (syncAssignments) setAssignments(data.assignments);
    },
    [contract.id],
  );

  // 把表單當下的值併回合約欄位快照（物件相關欄位在建立草稿時已帶入，不在表單編輯）。
  // 底稿一律取 fields 狀態而非載入當時的 contract.fields：不然在第①步改過的選用條款勾選，
  // 會在第②步按下一步時被載入當時的舊快照蓋掉。
  const readFields = useCallback((): ContractFields => {
    if (!ui) throw new Error('這個合約類型尚未支援建約流程');
    return ui.mergeFormValues(fields, form.getFieldsValue(true));
  }, [fields, form, ui]);

  // 每按「下一步」自動存草稿（規格 §7 五點基線第 5 點）
  const saveDraft = useCallback(
    async (next: ContractFields, nextSigFields: SignatureField[]): Promise<boolean> => {
      setSaving(true);
      const fail = (reason: string) => {
        setStepError(reason);
        setSaveFailed(true);
        return false;
      };
      try {
        const res = await fetch(`/api/contracts/${contract.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fields: next, signature_fields: nextSigFields, ...(methodFirst ? { signing_method: signingMethod } : {}) }),
        });
        if (!res.ok) return fail((await res.json()).error ?? '草稿儲存失敗');
        // 指派在欄位之後存：分流條件已存好，伺服器才驗得到席位。沒選完的不存
        const saved = pruneAssignments(next.routing, assignments, contract.contract_type).filter(
          (a) => a.entityId && a.practitionerId,
        );
        const assignRes = await fetch(`/api/contracts/${contract.id}/practitioners`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assignments: saved }),
        });
        if (!assignRes.ok) return fail((await assignRes.json()).error ?? '執業人員指派儲存失敗');
        // 當事人簽署人的 Email 由伺服端存指派時補進合約欄位（MIL-200），瀏覽器只知道姓名。存完後把伺服端補好的欄位讀回來。
        // 委託管理合約另有平台帶入的欄位（受託人、管理人員、建號）與委託人填的資料，存檔時伺服端重新帶入，也讀回來
        if (saved.some((a) => a.partySignerId) || ui?.hasMandateItems) {
          const fresh = await fetch(`/api/contracts/${contract.id}`);
          if (fresh.ok) {
            const { data } = (await fresh.json()) as { data: Contract };
            setFields(data.fields);
            if (ui && formMounted.current) form.setFieldsValue(ui.formValuesOf(data.fields));
            else {
              seedFields.current = data.fields;
              formSeeded.current = false;
            }
          }
        }
        // 委託標的清單在欄位與指派之後存。請求只帶租賃單位與範圍，快照由伺服器取，回傳的清單換掉記憶體裡的
        const itemsToSave = deriveMandateItems(ui, mandateItems, next);
        if (ui?.hasMandateItems && itemsToSave) {
          const itemsRes = await fetch(`/api/contracts/${contract.id}/mandate-items`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: itemsToSave.map(({ propertyId, scopes }) => ({ propertyId, scopes })) }),
          });
          if (!itemsRes.ok) return fail((await itemsRes.json()).error ?? '委託標的清單儲存失敗');
          setMandateItems(((await itemsRes.json()) as { data: { items: MandateItem[] } }).data.items);
        }
        setPdfVersion((v) => v + 1); // 欄位、指派與清單的改動要反映到 PDF 預覽
        await loadPractitioners(false);
        await syncReview();
        setDirty(false);
        setSaveFailed(false);
        return true;
      } finally {
        setSaving(false);
      }
    },
    [contract.id, contract.contract_type, assignments, loadPractitioners, syncReview, ui, mandateItems, form, methodFirst, signingMethod],
  );

  if (!ui) {
    return (
      <Alert
        type="warning"
        showIcon
        title="這個合約類型尚未支援建約流程"
        action={
          <Link href="/contracts">
            <Button size="small">回合約列表</Button>
          </Link>
        }
      />
    );
  }

  if (contract.status !== 'draft') {
    return (
      <Alert
        type="warning"
        showIcon
        title="此合約已送簽，不能再用建約流程編輯"
        description="修約請先撤回，再複製為新草稿重新編輯送簽。"
        action={
          <Link href={`/contracts/${contract.id}`}>
            <Button size="small" type="primary">
              前往合約詳情
            </Button>
          </Link>
        }
      />
    );
  }

  // 指派還沒從伺服器讀回來之前不檢查指派，避免步驟列閃一下錯誤
  const contractType = contract.contract_type;
  const definition = contractTypeDefinition(contractType);
  const labels = definition.labels;
  // 委託範圍由欄位推導的清單（MIL-212 畫面段甲），檢核與摘要都用它
  const effectiveItems = deriveMandateItems(ui, mandateItems, fields);
  const state = {
    contractType,
    fields,
    signatureFields: sigFields,
    assignments: practitionerData ? assignments : undefined,
    mandateItems: effectiveItems ?? undefined,
    pages: pageMap ?? undefined,
    // 新版型先選簽署方式（#785）：紙本不檢查簽名框。舊版型最後才選，前面的步驟照線上檢查
    ...(methodFirst ? { signingMethod } : {}),
  };
  const routingEvaluation = evaluateRouting(fields.routing, contractType);
  const seats = routingEvaluation.ok ? routingEvaluation.seats : undefined;
  const partiesOnly = !seats || isPartiesOnly(seats);
  // 有執業人員的簽署序列才在確認頁列出擋下原因並停用送簽；兩方序列沿用原本的行為（送簽時才提示）
  // 伺服器的送簽前檢查（資格、專任、Email 重複等）接在後面，同一句不重複列
  // 審閱期的原因由畫面依目前的交付日判定：預覽在記錄交付日之後會過期，所以預覽裡的審閱期原因不採用
  const { consentNotice, otherMessages: serverReasons } = splitServerSendReasons(withoutReviewReasons(practitionerData?.evaluation.reasons ?? []));
  const reviewState = reviewDeliveryState({ contractType, deliveredOn: review.deliveredOn, now: new Date() });
  // 審閱期不分簽署序列，兩方序列也擋。審閱期只擋線上送簽，紙本不擋（MIL-242、MIL-249），選紙本時不列這一條
  const reviewBlockReason = signingMethod === 'online' ? reviewState.blockReason : null;
  const sendReasons = [
    ...(partiesOnly ? [] : [...new Set([...sendBlockReasons(state), ...serverReasons])]),
    ...(reviewBlockReason ? [reviewBlockReason] : []),
  ];
  const renewalNotices = practitionerData?.evaluation.notices ?? [];
  // 執業主體是當事人的角色：姓名與 Email 由當事人簽署人帶入
  const entityRoles = routingEvaluation.ok ? entityPartyRoles(routingEvaluation.plan) : [];
  // 第②步停用的角色：執業主體，加上伺服器鎖住的甲方（MIL-212 畫面段甲，補丁二）
  const fieldLockedRoles = [...new Set([...entityRoles, ...initial.lockedPartyRoles])];

  // 委託管理（欄位拆成兩步）的每一步至多一個提示框：擋下一步的原因與其他提示合併（#261）
  const mergedNotices = isSplitFieldsUi(ui);
  const lastStep = wizardStepsFor(contractType).length - 1;
  // 確認送簽步驟的提示：只有委託管理才合成一個提示框，租賃類沿用各自獨立的 Alert
  const confirmItems = mergedNotices
    ? confirmNoticeItems({
        stepError,
        sendReasons,
        consentNotice,
        reviewCleared: reviewCleared && !review.deliveredOn,
        renewalNotices,
        sequence: {
          title: signingSequenceTitle(fields, contractType, practitionerData?.evaluation.merges),
          body: signingSequenceNotice(fields, contractType, practitionerData?.evaluation.merges),
        },
      })
    : [];
  const draft: DraftState = saving || sending ? 'saving' : saveFailed ? 'failed' : dirty ? 'unsaved' : 'saved';

  const goNext = async () => {
    setStepError(null);
    const nextFields = isFieldsStep ? readFields() : fields;
    const blocked = nextStepBlockReason(step, {
      contractType,
      fields: nextFields,
      signatureFields: sigFields,
      assignments,
      mandateItems: deriveMandateItems(ui, mandateItems, nextFields) ?? undefined,
      pages: pageMap ?? undefined,
    });
    if (blocked) {
      setStepError(blocked);
      // 填欄位的步驟同時觸發表單的欄位錯誤提示，顯示在欄位旁，焦點移到第一個錯誤欄位
      if (isFieldsStep) {
        form.validateFields().catch((info: { errorFields?: Array<{ name: (string | number)[] }> }) => {
          const first = info.errorFields?.[0];
          if (first) form.scrollToField(first.name, { focus: true });
        });
      }
      return;
    }
    setFields(nextFields);
    if (!(await saveDraft(nextFields, sigFields))) return;
    setStep(step + 1);
  };

  const markDirty = () => setDirty(true);

  // 合約類型畫面改欄位：先放記憶體，按「下一步」時隨草稿一起存
  const changeFields = (next: ContractFields) => {
    setFields(next);
    markDirty();
  };

  // 改欄位並立刻存檔（例如升版重建，出租人按了才會動）
  const commitFields = async (next: ContractFields, successMessage: string) => {
    setStepError(null);
    setFields(next);
    if (await saveDraft(next, sigFields)) message.success(successMessage);
  };

  // 第①步改分流條件：寫入 fields.routing，並依新的簽署序列整理簽署區域，按「下一步」時隨草稿存回
  const changeRouting = (routing: ContractRoutingConditions) => {
    const next = applyRoutingChange(fields, sigFields, routing, contractType);
    setFields(next.fields);
    setSigFields(next.signatureFields);
    setAssignments(pruneAssignments(routing, assignments, contractType));
    markDirty();
    if (next.removed > 0) message.warning(`簽署序列已沒有對應的席位，已移除 ${next.removed} 個簽署區域`);
  };

  // 選定當事人簽署人後，那一方的姓名由簽署人帶入，不開放手填（ADR-0018 決議 2）。
  // Email 不經過瀏覽器：存指派時由伺服端依所選的人補進合約欄位（MIL-200）
  const pickPartySigner = ({ role, signer }: PartySignerPick) => {
    const person = { name: signer?.name ?? '', email: '' };
    setFields((current) => applyPartySigner(current, role, person, contractType));
    form.setFieldsValue(ui.partyFormValues(role, person));
    markDirty();
  };

  // 執業人員指派區：簽署序列有執業人員席位時才有，放在第②步雙方資訊之後
  const practitionerSlot = partiesOnly ? null : (
    <Flex vertical gap="small">
      {entityRoles.length > 0 && !mergedNotices && (
        <Typography.Text type="secondary">
          {entityRoles.map((role) => signerRoleTitle(role, contractType)).join('、')}是執業主體，姓名與 Email 由下方選定的當事人簽署人帶入。
        </Typography.Text>
      )}
      <PractitionerAssignmentPanel
        contractType={contractType}
        options={practitionerData?.options ?? null}
        assignments={assignments}
        onChange={(next) => {
          setAssignments(next);
          markDirty();
        }}
        onPartySigner={pickPartySigner}
        merges={practitionerData?.evaluation.merges}
        disabled={saving}
        compact={mergedNotices}
      />
    </Flex>
  );

  const goPrev = () => {
    setStepError(null);
    if (isFieldsStep) setFields(readFields());
    setStep(step - 1);
  };

  // 資訊區點已完成的步驟或沒過的檢核：只能回到目前之前的步驟，往後仍要按「下一步」（P7）
  const goToStep = (index: number) => {
    if (index >= step) return;
    setStepError(null);
    if (isFieldsStep) setFields(readFields());
    setStep(index);
  };

  const send = async () => {
    setStepError(null);
    if (consentNotice) return;
    const [blocked] = sendBlockReasons(state);
    if (blocked) {
      setStepError(blocked);
      return;
    }
    if (signingMethod === 'online' && reviewState.blockReason) {
      setStepError(reviewState.blockReason);
      return;
    }
    if (!(await saveDraft(fields, sigFields))) return;
    setSending(true);
    // 線上送簽的請求維持原樣（沒有本文）。紙本帶 { method: 'paper' }
    const res = await fetch(
      `/api/contracts/${contract.id}/send`,
      signingMethod === 'paper'
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'paper' }) }
        : { method: 'POST' },
    );
    const json = await res.json();
    setSending(false);
    if (!res.ok) {
      // 委託人的資料只由委託人填（MIL-212 資料段二）：伺服器回原因碼時，提示業者請委託人到平台填寫
      const reason = json.error ?? '送簽失敗';
      // 審閱期閘門（MIL-242）：用固定文字。409 帶 signable_on 時顯示可簽日。交付日可能已被清空，重讀一次
      const reviewText = reviewSendFailureText(json, reviewState.signableOn);
      if (reviewText) {
        setStepError(reviewText);
        await syncReview();
        return;
      }
      setStepError(json.code === MANDATOR_CONTACT_REQUIRED_CODE ? `${mandatorContactRequiredNotice(mandatorEmailOf(fields))}。${reason}` : reason);
      return;
    }
    message.success(
      signingMethod === 'paper'
        ? SIGNING_METHOD_TEXT.paperSent
        : json.data.mock
          ? '已送簽（mock 模式，未實際呼叫點點簽）'
          : '已送出至點點簽',
    );
    router.push(`/contracts/${contract.id}`);
  };

  const summaryItems = [
    ...ui.summaryItems(fields, { labels, contractId: contract.id, mandateItems: effectiveItems ?? [] }),
    ...(seats && !partiesOnly
      ? [
          {
            key: 'practitioners',
            label: '執業人員',
            span: 2,
            children: Object.keys(practitionerData?.printed ?? {}).length ? (
              <Flex vertical gap={2}>
                {Object.entries(practitionerData?.printed ?? {}).map(([slot, p]) => (
                  <Typography.Text key={slot}>
                    {p.name}
                    {p.title ? `（${p.title}）` : ''}・{p.entityName}
                  </Typography.Text>
                ))}
              </Flex>
            ) : (
              '（尚未指派）'
            ),
          },
          {
            key: 'routing',
            label: '簽署序列',
            span: 2,
            // 同一人兼任時合併成一位簽署人，列出實際的簽署人（MIL-76）
            children: signerChainLabels(seats, practitionerData?.evaluation.merges ?? []).join(' → '),
          },
        ]
      : []),
    {
      key: 'signature',
      label: '簽署區',
      span: 2,
      children: (
        <SignatureChecklist fields={fields} signatureFields={sigFields} labels={labels} contractType={contractType} withDetail pages={pageMap} />
      ),
    },
  ];

  const nextButton =
    step < lastStep ? (
      <Button type="primary" loading={saving} onClick={() => void goNext()}>
        下一步 <RightOutlined />
      </Button>
    ) : (
      <ConfirmSendButton
        consentNotice={consentNotice}
        blocked={sendReasons.length > 0 || !definition.sendSupported}
        loading={saving || sending}
        onClick={() => void send()}
        reviewNoticeId={reviewState.canSend || signingMethod === 'paper' ? null : reviewStatusId}
      />
    );
  const prevButton = (
    <Button icon={<LeftOutlined />} onClick={goPrev} disabled={step === 0 || saving || sending}>
      上一步
    </Button>
  );
  const body = (
    <>
      {/* 新版型先決定簽署方式（#785）：它決定第 3 步要不要放簽名框，所以放在第 1 步最上面 */}
      {methodFirst && stepKey === 'property' && (
        <SigningMethodPicker
          value={signingMethod}
          onChange={(next) => {
            setSigningMethod(next);
            markDirty();
          }}
          disabled={saving}
        />
      )}

      {stepKey === 'property' && (
        <ui.PropertyStep
          stepError={stepError}
          fields={fields}
          routingPanel={
            <RoutingConditionsPanel
              value={fields.routing ?? DEFAULT_ROUTING}
              onChange={changeRouting}
              disabled={saving}
              brokerChoice={practitionerData?.brokerChoice}
            />
          }
          saving={saving}
          onFieldsChange={changeFields}
          onCommitFields={commitFields}
        />
      )}


      {isFieldsStep && (() => {
        const stepProps = {
          form,
          fields,
          labels,
          lockedPartyRoles: fieldLockedRoles,
          practitionerSlot,
          onFieldsChange: changeFields,
          onDirty: markDirty,
          mandateItems: effectiveItems ?? [],
        };
        if (!isSplitFieldsUi(ui)) return <ui.FieldsStep {...stepProps} />;
        return stepKey === 'parties' ? (
          <ui.PartiesStep {...stepProps} stepError={stepError} />
        ) : (
          <ui.ContentStep {...stepProps} stepError={stepError} />
        );
      })()}

      {stepKey === 'signature' && methodFirst && signingMethod === 'paper' && <PaperPrintGuide />}

      {stepKey === 'signature' && !(methodFirst && signingMethod === 'paper') && (
        // 檢核卡在上、預覽在下：預覽很高，放在兩欄的一欄會讓另一欄在首屏下方留一大片空白（impeccable：first-viewport-column-overflow）
        <Flex vertical gap="middle">
          <Card size="small" title="簽署區檢核">
            <SignatureChecklist
              fields={fields}
              signatureFields={sigFields}
              labels={labels}
              contractType={contractType}
              withDetail
              pages={pageMap}
            />
            {/* 委託管理的預覽不另畫警示（annexAlert），現況確認附件的規則在這裡留一行，原文不改 */}
            {mergedNotices && seats && pageMap && seatViewsMissingStatusAnnex(seats, sigFields, pageMap.statusAnnexPage).length > 0 && (
              <Typography.Text type="secondary" className="type-caption">
                現況確認附件必須由執業人員簽章。請在標示「現況確認附件頁」的那一頁新增簽名框。
              </Typography.Text>
            )}
          </Card>
          <Card
            size="small"
            title={partiesOnly ? `在預覽上為${labels.partyA}與${labels.partyB}各拖放至少一個簽名框` : '在預覽上為每個簽署席位各拖放至少一個簽名框'}
          >
            <SignatureFieldEditor
              pdfUrl={`/api/contracts/${contract.id}/pdf?v=${pdfVersion}`}
              value={sigFields}
              onChange={(next) => {
                setSigFields(next);
                markDirty();
              }}
              seats={seats}
              contractType={contractType}
              onPageMap={setPageMap}
              annexAlert={!mergedNotices}
            />
          </Card>
        </Flex>
      )}

      {stepKey === 'confirm' && (
        <>
          {mergedNotices ? (
            <div id={consentNotice ? CO_OWNER_CONSENT_NOTICE_ID : undefined} data-consent-code={consentNotice?.code}>
              <ContractNotice items={confirmItems} />
            </div>
          ) : (
            <SendBlockNotices consentNotice={consentNotice} sendReasons={sendReasons} />
          )}
          <ReviewDeliverySection
            contractId={contract.id}
            contractType={contractType}
            deliveredOn={review.deliveredOn}
            deliveredAt={review.deliveredAt}
            cleared={reviewCleared}
            onRecorded={applyReview}
            statusId={reviewStatusId}
            disabled={saving || sending}
            submitType={mergedNotices ? 'default' : undefined}
            clearedNotice={mergedNotices ? 'external' : undefined}
          />
          {!methodFirst && <SigningMethodPicker value={signingMethod} onChange={setSigningMethod} disabled={saving || sending} />}
          {!mergedNotices && (
            <Alert
              type="info"
              showIcon
              title={signingSequenceTitle(fields, contractType, practitionerData?.evaluation.merges)}
              description={signingSequenceNotice(fields, contractType, practitionerData?.evaluation.merges)}
            />
          )}
          <ui.ConfirmNotices fields={fields} />
          {!mergedNotices && renewalNotices.map((notice) => (
            <Alert key={notice.seatRuleId} type="warning" showIcon title="換證期限將到" description={`${notice.message}。換證窗口內仍可送簽。`} />
          ))}
          <Card size="small" title="送出前摘要">
            <Descriptions column={2} size="small" bordered items={summaryItems} />
          </Card>
        </>
      )}
    </>
  );

  if (layout === 'next') {
    return (
      <WorkspaceFrame
        title={`建立合約：草稿 #${shortUlid(contract.id)}`}
        status={DRAFT_STATE_TEXT[draft]}
        aside={{
          steps: contractWizardSteps(step, state),
          checks: contractWizardChecks(state, sendReasons),
          facts: contractWizardFacts(state, signingMethod),
        }}
        onSelectStep={goToStep}
        error={mergedNotices && stepKey !== 'signature' ? null : stepError}
        leave={<Link href="/contracts">先離開</Link>}
        prev={prevButton}
        next={nextButton}
      >
        {body}
      </WorkspaceFrame>
    );
  }

  return (
    <WizardFrame
      title={`建立合約：草稿 #${shortUlid(contract.id)}`}
      current={step}
      statuses={stepStatuses(step, state)}
      steps={wizardStepsFor(contractType)}
      wide={stepKey === 'signature'}
      error={mergedNotices && stepKey !== 'signature' ? null : stepError}
      draft={draft}
      leave={<Link href="/contracts">先離開</Link>}
      prev={prevButton}
      next={nextButton}
    >
      {body}
    </WizardFrame>
  );
}

export default function ContractWizard(props: { initial: ContractWizardInitial; layout?: ContractWizardLayout }) {
  return (
    <AntApp>
      <ContractWizardInner {...props} />
    </AntApp>
  );
}
