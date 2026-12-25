'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import WorkspaceFrame from '@/components/workspace/WorkspaceFrame';
import type { SendCheckReason } from '@/lib/contracts/send-check';
import { checkIsFresh, draftFieldAnchors, draftSendState, localDraftReasons, mergeDraftBlockers } from '@/lib/contract-draft/send-blockers';
import { shouldGuardLinkClick } from '@/lib/leave-guard';
import { applyAssignmentReadback } from '@/lib/contract-draft/assignment-readback';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import { buildDraftSpec, SIGNATURE_ANCHOR, TENANT_EMAIL_ANCHOR, type FieldSpec, type TenantLock } from '@/lib/contract-draft/spec';
import { saveStatusText } from '@/lib/contract-draft/save-status';
import { tenantEmailCorrectedNotice, tenantEmailReadback } from '@/lib/contract-draft/tenant-email-readback';
import { touchedAfterBlur, touchedAfterEdit } from '@/lib/contract-draft/touched';
import { draftPayload, initialDraftFields, setAt, tenantEmailUnsaved } from '@/lib/contract-draft/values';
import { mandateScopesForItems, usesManagementNotice } from '@/lib/management-notice';
import { normalizeScopes, type MandateItem } from '@/lib/mandate-schedule';
import { SIGNING_METHOD_TEXT, type SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import { NAV_LABEL } from '@/lib/nav/labels';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { canPlaceSignatureFields } from '@/lib/signature-fields-check';
import { evaluateRouting, hasPractitionerSeat } from '@/lib/signature-routing';
import type { Contract, ManagementContractFields, SignatureField } from '@/lib/types';
import DraftFormView from './DraftFields';
import LeaveNotice from './LeaveNotice';
import PractitionerArea, { type PractitionerAreaMode, type PractitionerAreaState } from './PractitionerArea';
import { createPractitionerAssigner, leaveWarningText, type AssignState, type LoadOutcome } from '@/lib/contract-draft/practitioner-assigner';
import SignatureEditor, { SeatSummary } from '@/components/signature-editor/SignatureEditor';
import { createDraftSaver, type SaveState } from '@/lib/contract-draft/draft-saver';
import { afterRecordAttempt, afterReviewReadback, decideReviewCommit, laterChangedAfterDeliveryOn, reviewDateFromReadback, reviewRecordedMessage, type ReviewRecord } from '@/lib/contract-draft/review-field';
import { taipeiDateOf } from '@/lib/review-period';
import { fetchDraftReadback, fetchPractitioners, fetchSendCheck, savePractitioners, recordReviewDelivery, remindMandator, saveDraftFields, saveMandateScopes, saveSignatureFields, saveSigningMethod } from '@/lib/contract-draft/draft-api';

// 新版草稿續編（#949，取代舊分步精靈的「填寫欄位」）。五種業務各自的欄位由 lib/contract-draft/spec 決定，這裡管狀態與存檔。
// - 自動存檔：改欄位後停 0.8 秒存，離開欄位立刻存，按「回到文件頁」先存完才離開；重新整理不遺失。存檔狀態寫在動作旁（role=status）。
// - 停在上次的位置：記住最後聚焦的欄位（瀏覽器本機），重開時捲到那裡；缺項連結帶 #錨點時以錨點為準。
// - 草稿以外的狀態唯讀：欄位全部停用、不存檔，合約送簽之後不得改寫（data-model 2.2、ADR-0006）。API 也會擋（409）。
// - 標的與平台帶入、委託人自己填的欄位不能改（#948），列在唯讀區。租賃與轉租的承租人姓名與 Email 例外，草稿階段能填（#1281）；
//   Email 格式不對時這一欄存成空白（草稿不留舊地址），畫面保留使用者打的字，狀態文字說草稿目前沒有承租人 Email，送簽前缺項也算它缺。
// - 審閱期的交付日走自己的 API（記錄時檢查日期）；只有契約內容（欄位）改動時資料庫會清掉交付日，所以欄位存檔後讀回；簽名框存檔不讀回（#1071、#1075）。
// - 執業人員簽章區（#1282）：需要執業人員簽章的合約，在簽署區之前選執業主體、當事人簽署人與執業人員。三項選完立刻存（走自己的 API），
//   存完重讀候選清單與合約欄位：包租業等由簽署人帶入的當事人姓名與 Email 由伺服端補，畫面讀回來，Email 不顯示。
// 簽署區（每位簽署人的簽名框）與 PDF 預覽是 #950：簽名框自己一個存檔排程（只送 signature_fields），欄位存完後預覽重新讀 PDF。
// 簽名框缺漏和欄位缺項是同一份送簽前缺項（lib/contract-doc/signature-blockers）。確認送簽是 #951。
// 簽署方式（#1137）：新草稿是「還沒選」，兩個選項都不勾，不顯示只屬於線上或紙本的說明與缺項。選了就存，送簽前得隨時改選，不動其他內容。

const SAVE_DELAY_MS = 800;
const POSITION_KEY = (id: string) => `contract-draft-position:${id}`;

export interface ContractDraftFormProps {
  contract: Contract;
  documentName: string;
  statusLabel: string;
  mandateItems: MandateItem[] | null;
  caseId: string;
  caseTitle: string;
  caseName: string;
  /** 載入時的送簽前檢查（#1167）。null 是檢查失敗；沒給是還沒檢查。 */
  initialCheck?: SendCheckResult | null;
  /** 不動產說明書簽署中或已完成時，承租人不能改（#1281）。 */
  tenantLock?: TenantLock | null;
  /** 能不能指派執業人員（需要管理案件成員的權限）。沒有時簽章區只讀（#1282）。 */
  canAssignPractitioners?: boolean;
}

type SendCheckResult = { sendable: boolean; method: SigningMethodChoice | null; reasons: SendCheckReason[] };

/** 委託管理：每個租賃單位的委託範圍由選配項目推導（送簽前檢核要求兩者一致）。 */
function itemsWithScopes(contract: Contract, fields: Record<string, unknown>, items: MandateItem[] | null): MandateItem[] | null {
  if (!items || contract.contract_type !== 'management') return items;
  const f = fields as unknown as ManagementContractFields;
  if (!usesManagementNotice(f)) return items;
  const scopes = normalizeScopes(mandateScopesForItems(f));
  return items.map((item) => ({ ...item, scopes: [...scopes] }));
}

/** 一次存檔做的事：欄位、委託範圍（委託管理，範圍有變才送），再讀回交付日。同步過的範圍記在這個函式的閉包裡。 */
function saveOf(
  contract: Contract,
  mandateItems: MandateItem[] | null,
  tenantLock: TenantLock | null,
  onReadback: (readback: { reviewDeliveredOn: string | null | undefined; changedAfterDeliveryOn: string | null; sentTenantEmail: string | undefined; tenantEmail: string | undefined }) => void,
  recordRevision: { get: () => number },
) {
  let syncedScopes = JSON.stringify(mandateItems?.map((i) => i.scopes) ?? null);
  return async (snapshot: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }> => {
    const snapshotContract = {
      ...contract,
      fields: snapshot as never,
    } as Contract;
    const snapshotItems = itemsWithScopes(contract, snapshot, mandateItems);
    const payload = draftPayload(buildDraftSpec(snapshotContract, snapshotItems, { tenantLock }), snapshot);
    const result = await saveDraftFields(contract.id, payload);
    if (!result.ok) return result;
    if (snapshotItems && contract.contract_type === 'management') {
      const scopes = JSON.stringify(snapshotItems.map((i) => i.scopes));
      if (scopes !== syncedScopes) {
        const synced = await saveMandateScopes(
          contract.id,
          snapshotItems.map((i) => ({
            propertyId: i.propertyId,
            scopes: i.scopes,
          })),
        );
        if (!synced.ok) return synced;
        syncedScopes = scopes;
      }
    }
    // 讀回期間若記錄了新的交付日，交付日的讀回已過期，不能蓋掉剛記錄的日期；承租人 Email 的讀回仍要用
    const revision = recordRevision.get();
    const readback = await fetchDraftReadback(contract.id);
    if (readback !== undefined) {
      onReadback({ reviewDeliveredOn: revision === recordRevision.get() ? readback.reviewDeliveredOn : undefined, changedAfterDeliveryOn: readback.changedAfterDeliveryOn, sentTenantEmail: typeof payload.tenantEmail === 'string' ? payload.tenantEmail : undefined, tenantEmail: readback.tenantEmail });
    }
    return { ok: true };
  };
}

export default function ContractDraftForm({ contract, documentName, statusLabel, mandateItems, caseId, caseTitle, caseName, initialCheck = null, tenantLock = null, canAssignPractitioners = true }: ContractDraftFormProps) {
  const router = useRouter();
  const readOnly = contract.status !== 'draft';
  const [fields, setFields] = useState<Record<string, unknown>>(() => (readOnly ? (contract.fields as unknown as Record<string, unknown>) : initialDraftFields(contract)));
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  // 後端把承租人 Email 換成案件更正後的值時，欄位旁的說明（#1268）。使用者再改 Email 就收掉
  const [emailNotice, setEmailNotice] = useState<{ email: string; notice: string } | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [review, setReview] = useState<ReviewRecord>({ on: contract.review_delivered_on ?? null, at: contract.review_delivered_at ?? null, cleared: false });
  const reviewDate = review.on;
  // 記錄過交付日之後，契約內容最後改動的台北日期（#1312）。交付日不得早於它；存檔讀回會更新，只往後走。沒有下限是 null
  const [changedAfterDeliveryOn, setChangedAfterDeliveryOn] = useState<string | null>(contract.changed_after_delivery_on ?? null);
  const [today] = useState(() => taipeiDateOf(new Date()));
  // 記錄交付日的次數：欄位存檔的讀回比對它，期間有新記錄就丟掉過期的讀回
  const [recordRevision] = useState(() => {
    let count = 0;
    return { get: () => count, bump: () => void (count += 1) };
  });
  const [reviewError, setReviewError] = useState<string | null>(null);
  // 剛記錄的交付日。提示文字由它與目前的簽署方式算（reviewRecordedMessage），改選簽署方式時才會跟著變
  const [recordedOn, setRecordedOn] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  // 再請委託人處理（#1321）：按鈕在「委託人填寫的資料」區
  const [remind, setRemind] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const onRemindMandator = useCallback(async () => {
    setRemind({ busy: true, message: null });
    const result = await remindMandator(contract.id);
    setRemind({ busy: false, message: result.message });
  }, [contract.id]);
  const [leaving, setLeaving] = useState(false);
  const [sigFields, setSigFields] = useState<SignatureField[]>(contract.signature_fields ?? []);
  const [sigSave, setSigSave] = useState<SaveState>({ kind: 'idle' });
  const [pageMap, setPageMap] = useState<PdfPageMap | null>(null);
  const [method, setMethod] = useState<SigningMethodChoice | null>(contract.signing_method ?? null);
  const [methodBusy, setMethodBusy] = useState(false);
  const [methodError, setMethodError] = useState<string | null>(null);
  const [pdfVersion, setPdfVersion] = useState(0);
  // 送簽前檢查（#1167）：存檔後重新檢查，不是每次按鍵。checkVersion 每次有存檔完成就加一，effect 讀最新結果
  const [check, setCheck] = useState<SendCheckResult | null>(initialCheck);
  const [checkVersion, setCheckVersion] = useState(0);
  const [checkedVersion, setCheckedVersion] = useState(0);

  // 執業人員簽章區（#1282）：候選清單與目前的指派在載入後讀；選完才存，存完讀回。流程在 practitioner-assigner
  const [practState, setPractState] = useState<PractitionerAreaState>({ status: 'loading' });
  const [assignments, setAssignments] = useState<PractitionerAssignmentInput[]>([]);
  const [assignState, setAssignState] = useState<AssignState>({ kind: 'idle' });
  // 離開提醒畫在使用者按下的位置旁：list 是「送簽前還差」的連結，footer 是底部的「回到文件頁」。n 讓重複提醒也會重新移入焦點
  const [leaveWarning, setLeaveWarning] = useState<{ text: string; place: 'list' | 'footer'; n: number } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const seatOptions = useRef<SeatOptions | null>(null);
  const leaveAcked = useRef(false);

  const current = useMemo(
    () =>
      ({
        ...contract,
        fields: fields as never,
        review_delivered_on: reviewDate,
        signature_fields: sigFields,
        signing_method: method,
      }) as Contract,
    [contract, fields, reviewDate, sigFields, method],
  );
  const items = useMemo(() => itemsWithScopes(contract, fields, mandateItems), [contract, fields, mandateItems]);
  const spec = useMemo(() => buildDraftSpec(current, items, { tenantLock }), [current, items, tenantLock]);

  // 欄位與簽名框是兩個存檔排程，畫面只顯示一個狀態：錯誤優先，其次儲存中、還沒儲存、已儲存
  const merged: SaveState = [save, sigSave].find((x) => x.kind === 'error') ?? [save, sigSave].find((x) => x.kind === 'saving') ?? [save, sigSave].find((x) => x.kind === 'dirty') ?? [save, sigSave].find((x) => x.kind === 'saved') ?? save;
  // 送簽前檢查是最新的：沒有未存的變更、沒有檢查中（#1167）
  const checkFresh = checkIsFresh({ checkedVersion, checkVersion, methodBusy, save: merged, assign: assignState });
  // 承租人 Email 格式不對：不會存進草稿，狀態文字與離開前都要說（#1281）
  const emailHeld = !readOnly && spec.sections.some((sec) => sec.fields.some((f) => f.id === TENANT_EMAIL_ANCHOR)) && tenantEmailUnsaved(fields);

  // 還缺的項目（#1167）：送簽前檢查（和送簽 API 同一份判斷）加上畫面即時算的缺項，合併成同一份清單，原因相同以檢查為準。
  // 清單照檢查；欄位旁的標記在檢查不是最新時只採畫面即時算的缺項，檢查結果還停在使用者改之前，會把已填對的欄位標成錯（#1281）
  const missing = useMemo(() => {
    if (readOnly) return { ids: new Set<string>(), list: [] as ReturnType<typeof mergeDraftBlockers>['items'] };
    const local = localDraftReasons({ contract: current, mandateItems: items, method, pages: pageMap, now: new Date() });
    const merge = { contract: current, mandateItems: items, caseId, check, local, tenantLock };
    return { ids: draftFieldAnchors({ ...merge, fresh: checkFresh }), list: mergeDraftBlockers(merge).items };
  }, [readOnly, current, items, method, pageMap, check, caseId, tenantLock, checkFresh]);

  // 存檔的排程在 draft-saver（可單獨測試），存什麼在 saveOf。合約與委託標的在這個頁面的生命週期內不變（整頁載入），所以只建一次
  const [saver] = useState(() =>
    createDraftSaver<Record<string, unknown>>({
      delayMs: SAVE_DELAY_MS,
      onState: (state) => {
        setSave(state);
        // 欄位存完，預覽重新讀 PDF：預覽和送出的 PDF 用同一份內容
        if (state.kind === 'saved') {
          setPdfVersion((v) => v + 1);
          setCheckVersion((v) => v + 1);
        }
      },
      save: saveOf(
        contract,
        mandateItems,
        tenantLock,
        ({ reviewDeliveredOn, changedAfterDeliveryOn: changedOn, sentTenantEmail, tenantEmail }) => {
          if (reviewDeliveredOn !== undefined) setReview((prev) => afterReviewReadback(prev, reviewDeliveredOn));
          setChangedAfterDeliveryOn((prev) => laterChangedAfterDeliveryOn(prev, changedOn));
          // 後端換了承租人 Email（案件更正過）：使用者沒再改時，欄位跟著換；說明只在欄位顯示的就是換過的值時出現
          if (!sentTenantEmail || !tenantEmail || tenantEmail === sentTenantEmail) return;
          setFields((prev) => {
            const swap = tenantEmailReadback({ sent: sentTenantEmail, readback: tenantEmail, current: String(prev.tenantEmail ?? '') });
            return swap ? { ...prev, tenantEmail: swap } : prev;
          });
          setEmailNotice({ email: tenantEmail, notice: tenantEmailCorrectedNotice(tenantEmail) });
        },
        recordRevision,
      ),
    }),
  );

  // 簽名框的存檔：只送 signature_fields。改簽名框不會清空交付日：審閱對象是條款內容，簽名框位置不是（#1071），所以存完不讀回。
  const [sigSaver] = useState(() =>
    createDraftSaver<SignatureField[]>({
      delayMs: SAVE_DELAY_MS,
      onState: (state) => {
        setSigSave(state);
        if (state.kind === 'saved') setCheckVersion((v) => v + 1);
      },
      save: (snapshot) => saveSignatureFields(contract.id, snapshot),
    }),
  );

  const onSignatureChange = useCallback(
    (next: SignatureField[]) => {
      setSigFields(next);
      sigSaver.changed(next);
    },
    [sigSaver],
  );

  const onChange = useCallback(
    (field: FieldSpec, value: unknown) => {
      const next = setAt(fields, field.path, value);
      setFields(next);
      saver.changed(next);
      // 重新輸入時先收掉這一欄的錯誤，離開欄位後才顯示（#1281）
      if (['text', 'email', 'textarea', 'number'].includes(field.kind)) setTouched((prev) => touchedAfterEdit(prev, field.id));
    },
    [fields, saver],
  );

  const onTouch = useCallback(
    (id: string) => {
      setTouched((prev) => touchedAfterBlur(prev, id));
      if (saver.isDirty()) void saver.flush();
    },
    [saver],
  );

  // 讀回的結果交給畫面。指派改到合約欄位：當事人與平台帶入的欄位換成讀回的，資料庫因此清掉的交付日也讀回來（#1282）
  const onPractitionersLoaded = useCallback(
    (outcome: LoadOutcome) => {
      if (outcome.payload) {
        seatOptions.current = outcome.payload.options;
        setPractState({ status: 'ready', payload: outcome.payload });
        // 使用者在儲存期間又選了別的：不用過期的讀回蓋掉畫面上的選擇
        if (!outcome.stale) setAssignments(outcome.payload.assignments);
      } else if (outcome.message) {
        const message = outcome.message;
        setPractState((prev) => (prev.status === 'ready' ? prev : { status: 'unavailable', message }));
      }
      if (outcome.readback) {
        const { fields: remote, reviewDeliveredOn, changedAfterDeliveryOn: changedOn } = outcome.readback;
        const options = seatOptions.current;
        const roles = options?.available ? [...new Set(options.seats.flatMap((seat) => (seat.partyRole ? [seat.partyRole] : [])))] : [];
        setFields((prev) => applyAssignmentReadback(contract.contract_type, prev, remote, roles));
        // 讀回期間記錄了新的交付日：讀回的是舊的，不蓋掉剛記錄的（和欄位存檔的讀回同一個規則）
        const date = reviewDateFromReadback({ revisionAtStart: outcome.mark, revisionNow: recordRevision.get(), readback: reviewDeliveredOn });
        if (date !== undefined) setReview((prev) => afterReviewReadback(prev, date));
        setChangedAfterDeliveryOn((prev) => laterChangedAfterDeliveryOn(prev, changedOn));
        setPdfVersion((v) => v + 1);
        setCheckVersion((v) => v + 1);
      }
    },
    [contract.contract_type, recordRevision],
  );

  const [assigner] = useState(() =>
    createPractitionerAssigner({
      deps: {
        save: (list) => savePractitioners(contract.id, list),
        fetchPractitioners: () => fetchPractitioners(contract.id),
        fetchReadback: () => fetchDraftReadback(contract.id),
      },
      getOptions: () => seatOptions.current,
      mark: () => recordRevision.get(),
      onState: (next) => {
        setAssignState(next);
        // 狀態變了，先前的離開提醒作廢
        leaveAcked.current = false;
        setLeaveWarning(null);
      },
      onLoaded: onPractitionersLoaded,
    }),
  );

  useEffect(() => {
    void assigner.load();
  }, [assigner]);

  const onAssign = useCallback(
    (next: PractitionerAssignmentInput[]) => {
      setAssignments(next);
      void assigner.assign(next);
    },
    [assigner],
  );

  // 欄位離開或輸入完成才呼叫（DraftFields 的 ReviewDeliveryField 先檢查過格式與「不得晚於今天」；這裡再檢查一次，檢查用時點是現在）
  const onReviewDate = useCallback(
    async (date: string) => {
      const decision = decideReviewCommit({ draft: date, recorded: null, today: taipeiDateOf(new Date()), changedAfterDeliveryOn });
      if (decision.kind === 'error') {
        setReviewError(decision.message);
        return;
      }
      setReviewBusy(true);
      setRecordedOn(null);
      setReviewError(null);
      // 先把還沒存的內容存完：欄位存檔會清掉交付日，順序反了就白記錄；簽名框存檔不清，一併存完是讓送簽前的資料齊全
      await saver.flush();
      await sigSaver.flush();
      // 指派存檔也會改到合約欄位而清掉交付日：先等它存完，免得它較晚存完時清掉剛記錄的日期（#1282）
      await assigner.flush();
      const result = await recordReviewDelivery(contract.id, date);
      setReviewBusy(false);
      const next = afterRecordAttempt(review, result);
      if (!result.ok) {
        setReviewError(next.error);
        return;
      }
      recordRevision.bump();
      setCheckVersion((v) => v + 1);
      setReview(next.review);
      setRecordedOn(next.recordedOn);
      // 預覽的 PDF 用目前的交付日印審閱日期：記錄之後重讀，不用重新整理就印出新日期（#1312）
      if (next.refreshPreview) setPdfVersion((v) => v + 1);
    },
    [contract.id, saver, sigSaver, assigner, recordRevision, review, changedAfterDeliveryOn],
  );

  // 存檔完成後重新讀送簽前檢查。較舊的回應不蓋掉較新的
  useEffect(() => {
    if (readOnly || checkVersion === 0) return;
    let stale = false;
    void fetchSendCheck(contract.id, method).then((next) => {
      if (stale) return;
      setCheck(next);
      setCheckedVersion(checkVersion);
    });
    return () => {
      stale = true;
    };
  }, [readOnly, checkVersion, contract.id, method]);

  // 必附現況確認附件還沒有內容時，畫面帶入預設清單；存下來，送簽前的檢查與畫面才看到同一份資料
  useEffect(() => {
    if (!readOnly && !(contract.fields as { statusAnnex?: unknown }).statusAnnex && (fields as { statusAnnex?: unknown }).statusAnnex) saver.changed(fields);
    // 只在載入時判斷一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 離開頁面前存完；頁籤切走時也存
  useEffect(() => {
    if (readOnly) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        void saver.flush();
        void sigSaver.flush();
        void assigner.flush();
      }
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (saver.isDirty() || saver.isBusy() || sigSaver.isDirty() || sigSaver.isBusy() || assigner.unsaved()) event.preventDefault();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onUnload);
      void saver.flush();
      void sigSaver.flush();
      void assigner.flush();
    };
  }, [readOnly, saver, sigSaver, assigner]);

  // 離開提醒出現時移入焦點與可見範圍（提醒在使用者按下的位置旁）
  useEffect(() => {
    if (!leaveWarning) return;
    noticeRef.current?.focus({ preventScroll: true });
    noticeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [leaveWarning]);

  // 回到上次的位置：網址有錨點（缺項連結）以錨點為準，沒有就用最後聚焦的欄位
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    let target: string | null = hash || null;
    if (!target) {
      try {
        target = window.localStorage.getItem(POSITION_KEY(contract.id));
      } catch {
        target = null;
      }
    }
    const el = target ? document.getElementById(target) : null;
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    if (hash) el.focus({ preventScroll: true });
  }, [contract.id]);

  const rememberPosition = (event: React.FocusEvent<HTMLElement>) => {
    const id = (event.target as HTMLElement).id;
    if (!id.startsWith('f-')) return;
    try {
      window.localStorage.setItem(POSITION_KEY(contract.id), id);
    } catch {
      // 本機儲存不可用時不記位置，不影響填寫
    }
  };

  const warnLeave = (place: 'list' | 'footer') => {
    leaveAcked.current = true;
    setLeaveWarning((prev) => ({ text: leaveWarningText(assigner.current()), place, n: (prev?.n ?? 0) + 1 }));
  };

  // 「送簽前還差」中離開這一頁的連結：指派沒存好時，提醒的做法和「回到文件頁」相同。同頁錨點不受影響
  const onLeaveLink = (event: React.MouseEvent<HTMLAnchorElement>, href: string) => {
    // 按修飾鍵或中鍵是要在新分頁開，這一頁留著，不攔
    if (!shouldGuardLinkClick(event) || !assigner.unsaved() || leaveAcked.current) return;
    event.preventDefault();
    void (async () => {
      await assigner.flush();
      if (!assigner.unsaved()) router.push(href);
      else warnLeave('list');
    })();
  };

  const finish = async () => {
    setLeaving(true);
    await saver.flush();
    await sigSaver.flush();
    await assigner.flush();
    if (saver.isDirty() || sigSaver.isDirty()) {
      setLeaving(false);
      return;
    }
    // 執業人員還沒進資料庫（沒選完或儲存失敗）：先提醒，再按一次才離開，不無聲遺失（#1282）。提醒依儲存完成後的最新狀態寫
    if (assigner.unsaved() && !leaveAcked.current) {
      warnLeave('footer');
      setLeaving(false);
      return;
    }
    router.push(`/contracts/${encodeURIComponent(contract.id)}`);
  };

  // 畫面說「可以送簽」的條件（#1167）：檢查是最新的（沒有未存的變更、沒有檢查中）、檢查回可以送簽、畫面沒有任何缺項
  const sendState = draftSendState({ items: missing.list, check, fresh: checkFresh });
  const saveText = saveStatusText({ readOnly, state: merged, emailHeld, assign: assignState });
  const routing = evaluateRouting((current.fields as { routing?: unknown }).routing, contract.contract_type);
  const signing = { seats: routing.ok ? routing.seats : null, reason: routing.ok ? '' : routing.reason };
  const chooseMethod = async (next: SigningMethodChoice) => {
    if (next === method) return;
    const before = method;
    setMethod(next);
    setMethodError(null);
    setMethodBusy(true);
    const result = await saveSigningMethod(contract.id, next);
    // 預覽讀資料庫的簽署方式：存完重新載入，紙本與線上的版面才會對
    setMethodBusy(false);
    if (result.ok) {
      setPdfVersion((v) => v + 1);
      setCheckVersion((v) => v + 1);
    }
    if (!result.ok) {
      // 沒存成功就退回原本的選擇，畫面和資料庫一致
      setMethod(before);
      setMethodError(result.message);
    }
  };
  const docHref = `/contracts/${encodeURIComponent(contract.id)}`;
  const areaMode: PractitionerAreaMode = readOnly ? 'left_draft' : canAssignPractitioners ? 'edit' : 'no_permission';

  return (
    <WorkspaceFrame
      title={documentName}
      trail={[
        { label: NAV_LABEL.cases, href: '/cases' },
        { label: caseTitle, href: `/cases/${encodeURIComponent(caseId)}` },
        { label: documentName, href: docHref },
      ]}
      tag={<Badge variant="outline">{statusLabel}</Badge>}
      context={<>{caseName}，繼續編輯草稿</>}
      status={saveText}
      error={
        merged.kind === 'error' ? (
          <span role="alert">
            {merged.message}
            。變更還在這個畫面上。離開欄位或再改一次，會重新儲存。
          </span>
        ) : undefined
      }
      aside={{
        facts: [
          { label: '狀態', value: statusLabel },
          { label: '合約', value: documentName },
        ],
      }}
    >
      {readOnly && (
        <p role="status" className="text-sm text-muted-foreground">
          這份合約已離開草稿，內容不能再修改。要改內容，請撤回後複製為新草稿。
        </p>
      )}
      {!readOnly && missing.list.length > 0 && (
        <section aria-label="送簽前還差" className="text-sm">
          <h2 className="min-h-9 font-medium leading-9">送簽前還差 {missing.list.length} 項</h2>
          <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
            {missing.list.map((m, i) => (
              <li key={`${i}-${m.key}`} className="break-words">
                {m.href ? (
                  m.href.startsWith('#') ? (
                    <a href={m.href} className="inline-flex min-h-6 items-center underline underline-offset-2">
                      {m.text}
                    </a>
                  ) : (
                    <Link href={m.href} onClick={(event) => onLeaveLink(event, m.href as string)} className="inline-flex min-h-6 items-center underline underline-offset-2">
                      {m.text}
                    </Link>
                  )
                ) : (
                  m.text
                )}
                {m.owner && <span>（請洽{m.owner}處理）</span>}
              </li>
            ))}
          </ul>
          {leaveWarning?.place === 'list' && <LeaveNotice text={leaveWarning.text} noticeRef={noticeRef} />}
        </section>
      )}
      {!readOnly && sendState === 'sendable' && (
        <p role="status" className="text-sm text-muted-foreground">
          沒有缺項，可以回到文件頁送簽。
        </p>
      )}
      <div onFocusCapture={rememberPosition}>
        <DraftFormView
          spec={spec}
          fields={fields}
          contractType={contract.contract_type}
          missingIds={missing.ids}
          touchedIds={touched}
          disabled={readOnly}
          onChange={onChange}
          onTouch={onTouch}
          tenantEmailNotice={emailNotice && emailNotice.email === fields.tenantEmail ? emailNotice.notice : null}
          mandatorReminder={{ ...remind, onRemind: () => void onRemindMandator() }}
          review={{ ...review, earliest: changedAfterDeliveryOn, message: reviewRecordedMessage({ recordedOn, currentOn: review.on, method }), error: reviewError, busy: reviewBusy, today, now: new Date(), method, onRecord: (d) => void onReviewDate(d), onEdit: () => setReviewError(null) }}
        />
      </div>
      <PractitionerArea
        contractType={contract.contract_type}
        state={practState}
        expected={routing.ok && hasPractitionerSeat(routing.seats)}
        assignments={assignments}
        onChange={onAssign}
        mode={areaMode}
        assign={assignState}
        onRetry={() => void assigner.retry()}
        onReload={() => {
          setPractState({ status: 'loading', retry: true });
          void assigner.load();
        }}
      />
      <section id={SIGNATURE_ANCHOR} tabIndex={-1} aria-labelledby="sec-signature" className="flex flex-col gap-3">
        <h2 id="sec-signature" className="min-h-9 border-b text-sm font-medium leading-9">
          簽署區與預覽
        </h2>
        {!readOnly && (
          <fieldset className="flex flex-col gap-1">
            <legend className="text-sm text-muted-foreground">{SIGNING_METHOD_TEXT.title}</legend>
            <div role="radiogroup" aria-label={SIGNING_METHOD_TEXT.title} className="flex flex-col gap-1">
              {(
                [
                  ['online', SIGNING_METHOD_TEXT.online, SIGNING_METHOD_TEXT.onlineHint],
                  ['paper', SIGNING_METHOD_TEXT.paper, SIGNING_METHOD_TEXT.paperHint],
                ] as const
              ).map(([value, label, hint]) => (
                <div key={value}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
                    <input type="radio" name="signing-method" value={value} checked={method === value} aria-describedby={`signing-method-${value}-hint`} disabled={methodBusy || leaving} onChange={() => void chooseMethod(value)} className="size-4" />
                    <span className="font-medium">{label}</span>
                  </label>
                  <p id={`signing-method-${value}-hint`} className="pl-6 text-sm text-muted-foreground">
                    {hint}
                  </p>
                </div>
              ))}
            </div>
            {methodError && (
              <p role="alert" className="text-sm text-destructive">
                {methodError}
              </p>
            )}
          </fieldset>
        )}
        {!readOnly && method === null && <p className="text-sm text-muted-foreground">{SIGNING_METHOD_TEXT.previewUnchosen}</p>}
        {method === 'paper' ? (
          <div className="flex flex-col gap-1.5 rounded-md border p-3 text-sm">
            <h3 className="font-medium">{SIGNING_METHOD_TEXT.paperGuideTitle}</h3>
            <p className="text-muted-foreground">{SIGNING_METHOD_TEXT.paperNoFields}下方預覽就是列印的版面。</p>
            <p>{SIGNING_METHOD_TEXT.paperStepsTitle}</p>
            <ol className="list-decimal space-y-0.5 pl-5">
              {SIGNING_METHOD_TEXT.paperSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className="text-muted-foreground">{SIGNING_METHOD_TEXT.paperNoMail}</p>
          </div>
        ) : canPlaceSignatureFields(readOnly, method) && signing.seats ? (
          <SeatSummary seats={signing.seats} fields={sigFields} pages={pageMap} />
        ) : null}
        {!signing.seats && !readOnly && <p className="text-sm text-destructive">{signing.reason}。{method !== null && '調整後才能放簽名框。'}</p>}
        <SignatureEditor
          // 預覽和送簽時產出的 PDF 用同一個產生函式。欄位存檔之後版本加一，編輯器重新讀 PDF
          source={`/api/contracts/${encodeURIComponent(contract.id)}/pdf?v=${pdfVersion}`}
          fields={sigFields}
          seats={signing.seats}
          contractType={contract.contract_type}
          method={method}
          readOnly={readOnly}
          onChange={onSignatureChange}
          onPageMap={setPageMap}
        />
      </section>
      <div className="flex items-center gap-3 border-t pt-4">
        {readOnly ? (
          <Button asChild variant="outline">
            <Link href={docHref}>回到文件頁</Link>
          </Button>
        ) : (
          <Button onClick={() => void finish()} disabled={leaving || methodBusy}>
            {leaving ? '儲存中…' : '儲存並回到文件頁'}
          </Button>
        )}
        {leaveWarning?.place === 'footer' && <LeaveNotice text={leaveWarning.text} noticeRef={noticeRef} />}
      </div>
    </WorkspaceFrame>
  );
}
