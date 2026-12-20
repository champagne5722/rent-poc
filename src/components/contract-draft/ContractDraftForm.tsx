'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SendButton } from '@/components/contract-doc/SendActions';
import GuidedCreateTemplate from '@/components/reui/templates/GuidedCreateTemplate';
import { draftSendPlan } from '@/lib/contract-doc/send-plan';
import { buildDraftSpec, buildDraftSteps, type FieldSpec } from '@/lib/contract-draft/spec';
import { draftBlockers, draftFacts, draftStepRows, missingCount, parsePosition, resolveLanding, type DraftPosition } from '@/lib/contract-draft/steps';
import { draftPayload, initialDraftFields, setAt } from '@/lib/contract-draft/values';
import { mandateScopesForItems, usesManagementNotice } from '@/lib/management-notice';
import { normalizeScopes, type MandateItem } from '@/lib/mandate-schedule';
import type { SigningMethodChoice } from '@/lib/labels/paper-signing-labels';
import { NAV_LABEL } from '@/lib/nav/labels';
import type { PdfPageMap } from '@/lib/pdf-layout';
import { evaluateRouting } from '@/lib/signature-routing';
import type { Contract, ManagementContractFields, SignatureField } from '@/lib/types';
import { ReadoutsView, StepFieldsView } from './DraftFields';
import { AnnexStepView, CONFIRM_BLOCKERS_ID, ConfirmStepView, FocusMemory, ReadOnlyNote, SignatureRegion, SigningStepView } from './DraftSteps';
import SignatureArea from './SignatureArea';
import { createDraftSaver, type SaveState } from './draft-saver';
import { fetchReviewDelivered, recordReviewDelivery, saveDraftFields, saveMandateScopes, saveSignatureFields, saveSigningMethod } from './draft-api';

// 新版草稿續編（#949，取代舊分步精靈的「填寫欄位」）。五種業務各自的欄位由 lib/contract-draft/spec 決定，這裡管狀態與存檔。
// 版型是引導式建立的範本（GuidedCreateTemplate，使用者 2026-12-20 選的「右欄是項目清單」）：中間一次只顯示一項，右欄列出全部項目與狀態。
// 這個檔只選範本並傳資料，畫面在範本、DraftFields 與 DraftSteps。
// - 項目：lib/contract-draft/spec 的 buildDraftSteps。點右欄任一項就切過去，不強迫照順序；切換前先把還沒存的變更存完，存不了就留在原地。
// - 缺項：lib/contract-draft/steps 的 draftBlockers，和送簽 API 同一組檢查，每個缺項歸到它所在的項目。
//   欄位旁的「還沒填」在碰過那個欄位、離開過那一項，或從缺項連結進來時才出現，不在剛打開時整頁報錯。
// - 自動存檔：改欄位後停 0.8 秒存，離開欄位立刻存，按「回到文件頁」先存完才離開；重新整理不遺失。存檔狀態寫在頁首（role=status）。
// - 停在上次的位置：記住在哪一項與最後聚焦的欄位（瀏覽器本機），重開時回到那一項並捲到欄位；網址帶 #錨點（文件頁「繼續編輯」的缺項連結）時以錨點為準，並聚焦那個欄位。
// - 最後一項「確認送簽」用文件頁同一顆送簽按鈕與確認視窗（SendActions），補齊前停用。
// - 草稿以外的狀態唯讀：欄位全部停用、不存檔，合約送簽之後不得改寫（data-model 2.2、ADR-0006）。API 也會擋（409）。
// - 當事人與標的由建立時帶入，不能改（#948）；平台帶入與委託人自己填的欄位列在唯讀區。
// - 審閱期的交付日走自己的 API（記錄時檢查日期）；只有契約內容（欄位）改動時資料庫會清掉交付日，所以欄位存檔後讀回；簽名框存檔不讀回（#1071、#1075）。
// 簽署區（每位簽署人的簽名框）與 PDF 預覽是 #950：簽名框自己一個存檔排程（只送 signature_fields），欄位存完後預覽重新讀 PDF。
// 簽名框缺漏和欄位缺項是同一份送簽前缺項（lib/contract-doc/signature-blockers）。確認送簽是 #951。

const SAVE_DELAY_MS = 800;
const POSITION_KEY = (id: string) => `contract-draft-position:${id}`;

export interface ContractDraftFormProps {
  contract: Contract;
  documentName: string;
  statusLabel: string;
  mandateItems: MandateItem[] | null;
  caseId: string;
  caseTitle: string;
  /** 現在（ISO 字串），由伺服器端給：審閱期滿了沒要看現在的時間，伺服器與瀏覽器要算出同一個畫面。 */
  now: string;
  /** 一開始顯示的項目（項目的 key）。沒給是第一項；瀏覽器載入後再依網址的錨點或上次的位置換過去。 */
  initialStep?: string;
}

/** 委託管理：每個租賃單位的委託範圍由選配項目推導（送簽前檢核要求兩者一致）。 */
function itemsWithScopes(contract: Contract, fields: Record<string, unknown>, items: MandateItem[] | null): MandateItem[] | null {
  if (!items || contract.contract_type !== 'management') return items;
  const f = fields as unknown as ManagementContractFields;
  if (!usesManagementNotice(f)) return items;
  const scopes = normalizeScopes(mandateScopesForItems(f));
  return items.map((item) => ({ ...item, scopes: [...scopes] }));
}

/** 一次存檔做的事：欄位、委託範圍（委託管理，範圍有變才送），再讀回交付日。同步過的範圍記在這個函式的閉包裡。 */
function saveOf(contract: Contract, mandateItems: MandateItem[] | null, onReviewDate: (date: string | null) => void) {
  let syncedScopes = JSON.stringify(mandateItems?.map((i) => i.scopes) ?? null);
  return async (snapshot: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }> => {
    const snapshotContract = {
      ...contract,
      fields: snapshot as never,
    } as Contract;
    const snapshotItems = itemsWithScopes(contract, snapshot, mandateItems);
    const result = await saveDraftFields(contract.id, draftPayload(buildDraftSpec(snapshotContract, snapshotItems), snapshot));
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
    const delivered = await fetchReviewDelivered(contract.id);
    if (delivered !== undefined) onReviewDate(delivered);
    return { ok: true };
  };
}

export default function ContractDraftForm({ contract, documentName, statusLabel, mandateItems, caseId, caseTitle, now, initialStep }: ContractDraftFormProps) {
  const router = useRouter();
  const readOnly = contract.status !== 'draft';
  const [fields, setFields] = useState<Record<string, unknown>>(() => (readOnly ? (contract.fields as unknown as Record<string, unknown>) : initialDraftFields(contract)));
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [reviewDate, setReviewDate] = useState<string | null>(contract.review_delivered_on ?? null);
  const [reviewMessage, setReviewMessage] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [sigFields, setSigFields] = useState<SignatureField[]>(contract.signature_fields ?? []);
  const [sigSave, setSigSave] = useState<SaveState>({ kind: 'idle' });
  const [pageMap, setPageMap] = useState<PdfPageMap | null>(null);
  const [method, setMethod] = useState<SigningMethodChoice>(contract.signing_method === 'paper' ? 'paper' : 'online');
  const [methodBusy, setMethodBusy] = useState(false);
  const [methodError, setMethodError] = useState<string | null>(null);
  const [pdfVersion, setPdfVersion] = useState(0);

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
  const spec = useMemo(() => buildDraftSpec(current, items), [current, items]);
  const steps = useMemo(() => buildDraftSteps(current, spec), [current, spec]);
  const at = useMemo(() => new Date(now), [now]);

  // 還缺的項目：和送簽 API 同一組檢查函式，每一筆帶所在的項目（lib/contract-draft/steps）
  const blockers = useMemo(() => draftBlockers({ contract: current, items, spec, steps, pages: pageMap, now: at }), [current, items, spec, steps, pageMap, at]);
  const missingIds = useMemo(() => new Set(blockers.flatMap((b) => (b.kind === 'missing' && b.anchor ? [b.anchor] : []))), [blockers]);
  const rows = useMemo(() => draftStepRows({ contract: current, spec, steps, blockers }), [current, spec, steps, blockers]);
  const plan = useMemo(() => draftSendPlan({ contract: current, mandateItems: items, now: at, pages: pageMap }), [current, items, at, pageMap]);

  // 目前在哪一項。記的是項目的 key：欄位改了之後項目可能增減（例如現況確認附件），key 不會跑掉
  const [stepKey, setStepKey] = useState(() => initialStep ?? steps[0].key);
  const stepIndex = Math.max(0, steps.findIndex((step) => step.key === stepKey));
  const step = steps[stepIndex];
  // 缺項要全部標出來的項目：離開過的，與從缺項連結進來的
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  // 換項目之後要捲到、聚焦的欄位。畫面換好才找得到那個欄位，所以先記下來，由下面的 effect 處理
  const [landing, setLanding] = useState<{ anchor: string; focus: boolean; seq: number } | null>(null);
  const landingSeq = useRef(0);

  // 存檔的排程在 draft-saver（可單獨測試），存什麼在 saveOf。合約與委託標的在這個頁面的生命週期內不變（整頁載入），所以只建一次
  const [saver] = useState(() =>
    createDraftSaver<Record<string, unknown>>({
      delayMs: SAVE_DELAY_MS,
      onState: (state) => {
        setSave(state);
        // 欄位存完，預覽重新讀 PDF：預覽和送出的 PDF 用同一份內容
        if (state.kind === 'saved') setPdfVersion((v) => v + 1);
      },
      save: saveOf(contract, mandateItems, setReviewDate),
    }),
  );

  // 簽名框的存檔：只送 signature_fields。改簽名框不會清空交付日：審閱對象是條款內容，簽名框位置不是（#1071），所以存完不讀回。
  const [sigSaver] = useState(() =>
    createDraftSaver<SignatureField[]>({
      delayMs: SAVE_DELAY_MS,
      onState: setSigSave,
      save: (snapshot) => saveSignatureFields(contract.id, snapshot),
    }),
  );

  /** 把還沒存的變更存完。存不了（網路斷線、被 API 擋下）回 false，錯誤寫在頁面上方。草稿以外的狀態沒有東西要存。 */
  const flushAll = useCallback(async (): Promise<boolean> => {
    if (readOnly) return true;
    await saver.flush();
    await sigSaver.flush();
    return !(saver.isDirty() || sigSaver.isDirty());
  }, [readOnly, saver, sigSaver]);

  const rememberPosition = useCallback(
    (position: DraftPosition) => {
      try {
        window.localStorage.setItem(POSITION_KEY(contract.id), JSON.stringify(position));
      } catch {
        // 本機儲存不可用時不記位置，不影響填寫
      }
    },
    [contract.id],
  );

  /** 切到另一項。先把還沒存的變更存完，存不了就留在原地。reveal：把目的地的缺項標出來（從缺項過去時）。 */
  const goTo = useCallback(
    async (index: number, target?: { anchor: string | null; focus: boolean }) => {
      const next = steps[index];
      if (!next) return;
      if (!(await flushAll())) return;
      setRevealed((prev) => {
        const out = new Set(prev).add(stepKey);
        if (target?.focus) out.add(next.key);
        return out;
      });
      setStepKey(next.key);
      if (target?.anchor) setLanding({ anchor: target.anchor, focus: target.focus, seq: ++landingSeq.current });
      rememberPosition({ step: next.key, field: target?.anchor ?? null });
    },
    [steps, stepKey, flushAll, rememberPosition],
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
    },
    [fields, saver],
  );

  const onTouch = useCallback(
    (id: string) => {
      setTouched((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      if (saver.isDirty()) void saver.flush();
    },
    [saver],
  );

  const onReviewDate = useCallback(
    async (date: string) => {
      setReviewBusy(true);
      setReviewMessage(null);
      // 先把還沒存的內容存完：欄位存檔會清掉交付日，順序反了就白記錄；簽名框存檔不清，一併存完是讓送簽前的資料齊全
      await saver.flush();
      await sigSaver.flush();
      const result = await recordReviewDelivery(contract.id, date);
      setReviewBusy(false);
      if (!result.ok) {
        setReviewMessage(result.message);
        return;
      }
      setReviewDate(result.deliveredOn);
      setReviewMessage(result.signableOn ? `已記錄。${result.signableOn} 起可以送簽。` : '已記錄。');
    },
    [contract.id, saver, sigSaver],
  );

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
      }
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (saver.isDirty() || saver.isBusy() || sigSaver.isDirty() || sigSaver.isBusy()) event.preventDefault();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onUnload);
      void saver.flush();
      void sigSaver.flush();
    };
  }, [readOnly, saver, sigSaver]);

  // 回到上次的位置：網址有錨點（缺項連結）以錨點為準，沒有就用上次停的那一項與欄位。
  // 網址的錨點之後又變了（同一頁裡點了別的缺項連結）也照著換。項目與欄位清單用載入當時的那一份就夠，所以只在載入時接一次
  const landFromLocation = useRef<() => void>(() => undefined);
  useEffect(() => {
    landFromLocation.current = () => {
      let stored: DraftPosition | null = null;
      try {
        stored = parsePosition(window.localStorage.getItem(POSITION_KEY(contract.id)));
      } catch {
        stored = null;
      }
      const target = resolveLanding(steps, spec, decodeURIComponent(window.location.hash.slice(1)), stored);
      if (target.index === 0 && !target.anchor) return;
      void goTo(target.index, { anchor: target.anchor, focus: target.focus });
    };
  });
  useEffect(() => {
    const land = () => landFromLocation.current();
    land();
    window.addEventListener('hashchange', land);
    return () => window.removeEventListener('hashchange', land);
  }, []);

  // 換到那一項之後，捲到要去的欄位；從缺項連結進來的聚焦它
  useEffect(() => {
    if (!landing) return;
    const el = document.getElementById(landing.anchor);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    if (landing.focus) el.focus({ preventScroll: true });
  }, [landing, stepKey]);

  const rememberField = (event: React.FocusEvent<HTMLElement>) => {
    const id = (event.target as HTMLElement).id;
    if (id.startsWith('f-')) rememberPosition({ step: stepKey, field: id });
  };

  const docHref = `/contracts/${encodeURIComponent(contract.id)}`;
  const finish = async () => {
    setLeaving(true);
    if (!(await flushAll())) {
      setLeaving(false);
      return;
    }
    router.push(docHref);
  };

  // 欄位與簽名框是兩個存檔排程，畫面只顯示一個狀態：錯誤優先，其次儲存中、還沒儲存、已儲存
  const merged: SaveState = [save, sigSave].find((x) => x.kind === 'error') ?? [save, sigSave].find((x) => x.kind === 'saving') ?? [save, sigSave].find((x) => x.kind === 'dirty') ?? [save, sigSave].find((x) => x.kind === 'saved') ?? save;
  const saveText = readOnly
    ? null
    : merged.kind === 'saving'
      ? '儲存中…'
      : merged.kind === 'saved'
        ? '已儲存'
        : merged.kind === 'error'
          ? '儲存失敗'
          : merged.kind === 'dirty'
            ? '還沒儲存'
            : '變更會自動儲存';
  const routing = evaluateRouting((current.fields as { routing?: unknown }).routing, contract.contract_type);
  const chooseMethod = async (next: SigningMethodChoice) => {
    if (next === method) return;
    const before = method;
    setMethod(next);
    setMethodError(null);
    setMethodBusy(true);
    const result = await saveSigningMethod(contract.id, next);
    // 預覽讀資料庫的簽署方式：存完重新載入，紙本與線上的版面才會對
    setMethodBusy(false);
    if (result.ok) setPdfVersion((v) => v + 1);
    if (!result.ok) {
      // 沒存成功就退回原本的選擇，畫面和資料庫一致
      setMethod(before);
      setMethodError(result.message);
    }
  };

  const missing = missingCount(blockers);
  const previous = stepIndex > 0 ? steps[stepIndex - 1] : null;
  const following = stepIndex < steps.length - 1 ? steps[stepIndex + 1] : null;
  const fieldsProps = { fields, contractType: contract.contract_type, missingIds, touchedIds: touched, revealMissing: revealed.has(step.key), disabled: readOnly, onChange, onTouch, reviewDate, reviewMessage, reviewBusy, onReviewDate: (d: string) => void onReviewDate(d) };

  return (
    <GuidedCreateTemplate
      title={documentName}
      trail={[
        { label: NAV_LABEL.cases, href: '/cases' },
        { label: caseTitle, href: `/cases/${encodeURIComponent(caseId)}` },
      ]}
      statusLabel={statusLabel}
      saveStatus={saveText}
      exit={readOnly ? { label: '回到文件頁', href: docHref } : { label: leaving ? '儲存中…' : '儲存並回到文件頁', onClick: () => void finish(), disabled: leaving }}
      stepsTitle="要完成的項目"
      stepsSummary={readOnly ? undefined : missing > 0 ? `還缺 ${missing} 項` : '都填好了'}
      steps={rows}
      current={stepIndex}
      onSelectStep={(index) => void goTo(index)}
      factsTitle="這份合約"
      facts={draftFacts(current, documentName, items)}
      intro={step.intro}
      error={merged.kind === 'error' ? `${merged.message}。變更還在這個畫面上。離開欄位或再改一次，會重新儲存。` : undefined}
      previous={previous ? { label: '上一項', onClick: () => void goTo(stepIndex - 1) } : undefined}
      next={following ? { label: `下一項：${following.title}`, onClick: () => void goTo(stepIndex + 1) } : undefined}
    >
      {readOnly && <ReadOnlyNote />}
      {step.kind === 'readout' && <ReadoutsView readouts={spec.readouts} missingIds={missingIds} />}
      {step.kind === 'fields' && (
        <FocusMemory onFocus={rememberField}>
          <StepFieldsView stepTitle={step.title} sections={spec.sections.filter((s) => step.sectionIds.includes(s.id))} {...fieldsProps} />
        </FocusMemory>
      )}
      {step.kind === 'annex' && <AnnexStepView contractId={contract.id} blockers={blockers} />}
      {step.kind === 'signature' && (
        <SigningStepView
          readOnly={readOnly}
          method={method}
          methodBusy={methodBusy}
          methodError={methodError}
          onMethod={(next) => void chooseMethod(next)}
          seats={routing.ok ? routing.seats : null}
          reason={routing.ok ? '' : routing.reason}
          sigFields={sigFields}
          pageMap={pageMap}
        />
      )}
      {/* 簽署區一直掛著，不在那一項時藏起來：PDF 讀完才知道現況確認附件在第幾頁，缺項的檢查要用（signatureBoxBlockers） */}
      <SignatureRegion active={step.kind === 'signature'}>
        <SignatureArea
          contractId={contract.id}
          fields={sigFields}
          seats={routing.ok ? routing.seats : null}
          readOnly={readOnly}
          paper={method === 'paper'}
          version={pdfVersion}
          onChange={onSignatureChange}
          onPageMap={setPageMap}
        />
      </SignatureRegion>
      {step.kind === 'confirm' && !readOnly && (
        <ConfirmStepView
          documentName={documentName}
          signers={plan?.signers ?? []}
          method={method}
          steps={steps}
          blockers={blockers}
          onGo={(index, anchor) => void goTo(index, { anchor, focus: true })}
          send={<SendButton id={contract.id} documentName={documentName} signers={plan?.signers ?? []} method={method} size="default" disabled={blockers.length > 0} describedBy={blockers.length > 0 ? CONFIRM_BLOCKERS_ID : undefined} beforeOpen={flushAll} />}
        />
      )}
    </GuidedCreateTemplate>
  );
}
