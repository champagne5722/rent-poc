'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import InfoTemplate, { type InfoConfirm, type InfoField, type InfoSection } from '@/components/reui/templates/InfoTemplate';
import {
  DECISION_DONE_TEXT,
  KIND_LABELS,
  PERIOD_HINT,
  SCOPE_NOTE_HINT,
  checkItems,
  closedReasonText,
  consentStatusOf,
  endDoneText,
  postDecision,
  postEnd,
  recheckText,
  validateEndFormValues,
  validateReviewForm,
  type DeskFailure,
  type EndFormField,
  type ReviewFormField,
  type ReviewFormValues,
} from '@/lib/co-owner-consent/desk-view';
import {
  CONSENT_TEMPLATE_VERSIONS,
  CURRENT_CONSENT_TEMPLATE_VERSION,
  END_REASONS,
  END_REASON_LABELS,
  REJECT_REASONS,
  REJECT_REASON_LABELS,
  SCOPE_NOTE_MAX,
  isRejectReason,
  type EndReason,
} from '@/lib/co-owner-consent/review';
import { NAV_LABEL } from '@/lib/nav/labels';
import type { CoOwnerPreview, CoOwnerReviewHeader } from '@/lib/ownership/co-owner-desk';
import { formatTaipeiDateTime } from '@/lib/ownership/format';
import { formatShare } from '@/lib/ownership/roster-form';
import { shortUlid } from '@/lib/pg/ulid';
import { queueTypeLabel } from '@/lib/practice-entities/display';
import { statusPresentation } from '@/lib/status-presentation';
import type { CoOwnerConsentKind, CoOwnerConsentStatus } from '@/lib/types';

// 審核台的共有人同意書核對（MIL-227 畫面段甲，資料段二甲的四個 route）。資訊頁版型（#1131），這個檔只把資料整理成版型要的區段，
// 不寫樣式與原生元素（G5，路由登記表 src/lib/ui-structure/route-registry.mjs）。
// 營運者開啟原檔（新分頁，每次開啟都寫稽核事件），對照涵蓋的共有人（遮罩姓名、登記次序、應有部分）後通過或退回。
// 重驗的問題不是 null 時（所有權部已換新等）只能退回。已通過而且還沒失效的同意書，營運者能記錄共有人撤回同意。
// 頁面沒有身分證字號的輸入欄。範圍備註的提示寫明不得含身分證字號。畫面不內嵌原檔，也不把備註放進網址或錯誤訊息。
// 同意書綁的目標有兩種：合約（屋主自己的租賃合約），或申請加租賃單位（業者主辦的合約，屋主補同意書，畫面段丙）。
// 申請目標時，同意書資訊標明「委託申請的同意書」，地址顯示租賃單位的地址，沒有合約連結。
// 判定與撤回的送出都是頁首右端的主要動作（#1128 D10），送出前再確認一次（#944 第 3 條）；確認失敗時視窗維持開啟。
// 送出的結果寫在標題下的一行狀態文字，不用浮動訊息。
// 平台範本 PDF 與「依當事人請求清除檔案」不在這一段。

/** 現在的列號對不上最新所有權部時顯示的文字。 */
export const ROW_UNMAPPED_TEXT = '已對不上最新所有權部';

const REVIEW_FORM = 'co-owner-review';
const END_FORM = 'co-owner-end';

interface Step {
  headline: string;
  owner: string;
  detail: string;
}

const STEPS: Record<CoOwnerConsentStatus, Step> = {
  pending_review: { headline: '核對同意書原檔並判定', owner: '平台營運者', detail: '開啟原檔，對照下方涵蓋的共有人，逐項確認後通過或退回。' },
  verified: { headline: '已通過核對，不需要處理', owner: '平台營運者', detail: '共有人通知撤回同意時，在下方記錄。' },
  rejected: { headline: '已退回，等待屋主重新上傳', owner: '屋主', detail: '退回的同意書不計入門檻。' },
  ended: { headline: '已記錄撤回同意，不需要處理', owner: '平台營運者', detail: '這份同意書不再計入門檻。' },
  withdrawn: { headline: '屋主已撤下，不需要處理', owner: '屋主', detail: '撤下的同意書不計入門檻，原檔不能開啟。' },
};

const fetcher: typeof fetch = (input, init) => fetch(input, init);
const REJECT_OPTIONS = REJECT_REASONS.map((value) => ({ value, label: REJECT_REASON_LABELS[value] }));
const TEMPLATE_OPTIONS = CONSENT_TEMPLATE_VERSIONS.map((value) => ({ value, label: value === CURRENT_CONSENT_TEMPLATE_VERSION ? `${value}（目前的版本）` : value }));
const END_OPTIONS = END_REASONS.map((value) => ({ value, label: END_REASON_LABELS[value] }));

type Errors<F extends string> = Partial<Record<F, string>>;
export type Pending = { form: 'review'; body: Record<string, unknown>; verdict: 'verify' | 'reject'; rejectReason: string | null } | { form: 'end'; body: { reason: EndReason; requested_on: string } };

export function confirmText(pending: Pending): Pick<InfoConfirm, 'title' | 'body' | 'okText'> {
  if (pending.form === 'end') {
    return {
      title: '確認記錄撤回同意',
      body: `記錄後不能還原。原因：${END_REASON_LABELS[pending.body.reason]}。當事人通知平台的日期：${pending.body.requested_on}。`,
      okText: '確認記錄',
    };
  }
  if (pending.verdict === 'reject') {
    const reason = pending.rejectReason && isRejectReason(pending.rejectReason) ? REJECT_REASON_LABELS[pending.rejectReason] : '';
    return { title: '確認退回這份同意書', body: `退回原因：${reason}。退回後不能改判，屋主要重新上傳才能再核對。`, okText: '確認退回' };
  }
  return {
    title: '確認通過核對',
    body: '通過後，這份同意書開始計入共有人同意的門檻，不能改回待核對。之後共有人撤回同意時，用「記錄撤回同意」處理。',
    okText: '確認通過',
  };
}

export function reviewFields(kind: CoOwnerConsentKind, values: ReviewFormValues, errors: Errors<ReviewFormField>, verifyBlocked: boolean, set: (patch: ReviewFormValues, field: ReviewFormField) => void): InfoField[] {
  const fields: InfoField[] = [
    {
      type: 'radio',
      name: 'verdict',
      label: '判定',
      value: values.verdict,
      options: [
        { value: 'verify', label: '通過核對', disabled: verifyBlocked },
        { value: 'reject', label: '退回' },
      ],
      error: errors.verdict,
      onChange: (v) => set({ verdict: v === 'verify' ? 'verify' : 'reject' }, 'verdict'),
    },
  ];
  if (values.verdict === 'verify') {
    fields.push({
      type: 'checks',
      name: 'checks',
      label: '核對項（每一項都符合才能通過）',
      value: values.checks ?? [],
      options: checkItems(kind).map((item) => ({ value: item.key, label: item.label })),
      error: errors.checks,
      onChange: (v) => set({ checks: v as ReviewFormValues['checks'] }, 'checks'),
    });
    if (kind === 'consent_letter') {
      fields.push({
        type: 'select',
        name: 'templateVersion',
        label: '文件上印的範本版本',
        placeholder: '請選擇範本版本',
        value: values.templateVersion,
        options: TEMPLATE_OPTIONS,
        error: errors.templateVersion,
        onChange: (v) => set({ templateVersion: v }, 'templateVersion'),
      });
    }
    fields.push(
      { type: 'date', name: 'periodStart', label: '文件期間的開始日（選填）', hint: PERIOD_HINT, value: values.periodStart, error: errors.periodStart, onChange: (v) => set({ periodStart: v }, 'periodStart') },
      { type: 'date', name: 'periodEnd', label: '文件期間的結束日（選填）', value: values.periodEnd, error: errors.periodEnd, onChange: (v) => set({ periodEnd: v }, 'periodEnd') },
      { type: 'textarea', name: 'scopeNote', label: '範圍備註（選填）', hint: SCOPE_NOTE_HINT, maxLength: SCOPE_NOTE_MAX, value: values.scopeNote, error: errors.scopeNote, onChange: (v) => set({ scopeNote: v }, 'scopeNote') },
    );
  }
  if (values.verdict === 'reject') {
    fields.push({
      type: 'select',
      name: 'rejectReason',
      label: '退回原因',
      placeholder: '請選擇退回原因',
      hint: '屋主端只會看到這個固定的原因，不會看到其他說明。',
      value: values.rejectReason,
      options: REJECT_OPTIONS,
      error: errors.rejectReason,
      onChange: (v) => set({ rejectReason: v }, 'rejectReason'),
    });
  }
  return fields;
}

function Review({ header, preview, today }: { header: CoOwnerReviewHeader; preview: CoOwnerPreview; today: string }) {
  const router = useRouter();
  const status = consentStatusOf(preview);
  const step = STEPS[status];
  const pendingReview = status === 'pending_review';
  // 待核對而且重驗有問題：只能退回
  const problem = pendingReview ? preview.problem : null;
  const verifyBlocked = problem !== null;
  const forRequest = preview.contractId === null && preview.requestId !== null;
  // 已結案的退回原因與失效原因：只顯示固定文字，不顯示備註
  const closedReason = closedReasonText(status, preview);

  const [review, setReview] = useState<ReviewFormValues>({ verdict: verifyBlocked ? 'reject' : undefined, templateVersion: CURRENT_CONSENT_TEMPLATE_VERSION, checks: [] });
  const [reviewErrors, setReviewErrors] = useState<Errors<ReviewFormField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [end, setEnd] = useState<{ endReason?: string; requestedOn?: string }>({});
  const [endErrors, setEndErrors] = useState<Errors<EndFormField>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // 送出的結果與「項目狀態已變」的說明：寫在標題下的一行狀態文字
  const [result, setResult] = useState<{ text: string; tone?: 'error' } | null>(null);

  const setReviewField = (patch: ReviewFormValues, field: ReviewFormField) => {
    setReview((v) => ({ ...v, ...patch }));
    setReviewErrors((e) => ({ ...e, [field]: undefined }));
  };

  // 欄位錯誤：顯示在欄位旁，版型把焦點移過去。確認視窗開著時先關掉，焦點才到得了欄位
  const showFailure = (failure: DeskFailure, form: 'review' | 'end') => {
    switch (failure.kind) {
      case 'field':
        setPending(null);
        if (form === 'review') setReviewErrors({ [failure.field]: failure.message });
        else setEndErrors({ [failure.field]: failure.message });
        return;
      case 'stale':
        setPending(null);
        setResult({ text: failure.message, tone: 'error' });
        router.refresh();
        return;
      default:
        // 通過的條件沒滿足、重驗不過、沒有權限或網路錯誤：視窗維持開啟，顯示固定的原因文字
        setModalError(failure.message);
    }
  };

  const submitReview = () => {
    setFormError(null);
    const checked = validateReviewForm(preview.kind, review);
    if (!checked.ok) {
      setReviewErrors({ [checked.error.field]: checked.error.message });
      return;
    }
    setModalError(null);
    setPending({ form: 'review', body: checked.body, verdict: review.verdict === 'reject' ? 'reject' : 'verify', rejectReason: review.rejectReason ?? null });
  };

  const submitEnd = () => {
    const checked = validateEndFormValues(end, today);
    if (!checked.ok) {
      setEndErrors({ [checked.error.field]: checked.error.message });
      return;
    }
    setModalError(null);
    setPending({ form: 'end', body: checked.body });
  };

  const confirmNow = async () => {
    if (!pending) return;
    setModalError(null);
    setBusy(true);
    if (pending.form === 'review') {
      const outcome = await postDecision(fetcher, header.id, pending.body);
      setBusy(false);
      if (outcome.kind === 'ok') {
        setPending(null);
        setResult({ text: DECISION_DONE_TEXT[outcome.outcome] });
        router.refresh();
        return;
      }
      // 重驗不過時，把原因也留在表單上，營運者關掉視窗後仍然看得到
      if (outcome.failure.kind === 'recheck_failed' || outcome.failure.kind === 'checks_failed') setFormError(outcome.failure.message);
      showFailure(outcome.failure, 'review');
      return;
    }
    const outcome = await postEnd(fetcher, header.id, pending.body);
    setBusy(false);
    if (outcome.kind === 'ok') {
      setPending(null);
      setResult({ text: endDoneText(outcome.afterSigning) });
      router.refresh();
      return;
    }
    showFailure(outcome.failure, 'end');
  };

  const sections: InfoSection[] = [
    {
      kind: 'facts',
      id: 'consent',
      title: forRequest ? '同意書資訊（委託申請的同意書）' : '同意書資訊',
      facts: [
        { label: '種類', value: KIND_LABELS[preview.kind] },
        { label: '序號', value: `${forRequest ? '這個租賃單位' : '這份合約'}的第 ${preview.seq} 份` },
        { label: '上傳時間', value: formatTaipeiDateTime(preview.uploadedAt) },
        { label: forRequest ? '租賃單位地址（核對房屋門牌）' : '物件地址（核對房屋門牌）', value: preview.address ?? '—' },
        ...(closedReason ? [{ label: closedReason.label, value: closedReason.text }] : []),
        status === 'withdrawn' ? { label: '原檔', value: '屋主已撤下，原檔不能開啟' } : { label: '原檔', value: '在新分頁開啟原檔', href: preview.fileUrl, external: true },
      ],
      note: '每次開啟原檔都會留下稽核紀錄。畫面不內嵌原檔。',
    },
    {
      kind: 'table',
      id: 'entries',
      title: '涵蓋的共有人',
      caption: `同意書涵蓋的共有人（共 ${preview.entries.length} 位）`,
      columns: ['上傳時的列號', '現在的列號', '登記次序', '遮罩姓名', '應有部分'],
      rows: preview.entries.map((e) => ({
        key: String(e.recordedRowNo),
        cells: [
          { text: `第 ${e.recordedRowNo} 列` },
          e.currentRowNo === null ? { text: ROW_UNMAPPED_TEXT, tone: 'error' as const } : { text: `第 ${e.currentRowNo} 列` },
          { text: e.registrationSeq ?? '—' },
          { text: e.holderMasked },
          { text: e.share ? formatShare(e.share.num, e.share.den) : '—' },
        ],
      })),
    },
  ];
  if (pendingReview) {
    sections.push({
      kind: 'form',
      id: REVIEW_FORM,
      title: '判定',
      fields: reviewFields(preview.kind, review, reviewErrors, verifyBlocked, setReviewField),
      error: formError ?? undefined,
      disabled: busy,
      onSubmit: submitReview,
    });
  }
  if (status === 'verified') {
    sections.push({
      kind: 'form',
      id: END_FORM,
      title: '記錄撤回同意',
      description: '共有人通知平台撤回同意時，在這裡記錄。記錄後，這份同意書不再計入門檻，也不能改回已通過。合約已經簽署的，已簽的合約不受影響，只記錄。',
      fields: [
        {
          type: 'select',
          name: 'endReason',
          label: '撤回的原因',
          placeholder: '請選擇撤回的原因',
          value: end.endReason,
          options: END_OPTIONS,
          error: endErrors.endReason,
          onChange: (v) => {
            setEnd((x) => ({ ...x, endReason: v }));
            setEndErrors((x) => ({ ...x, endReason: undefined }));
          },
        },
        {
          type: 'date',
          name: 'requestedOn',
          label: '當事人通知平台的日期',
          hint: '不得晚於今天。',
          max: today,
          value: end.requestedOn,
          error: endErrors.requestedOn,
          onChange: (v) => {
            setEnd((x) => ({ ...x, requestedOn: v }));
            setEndErrors((x) => ({ ...x, requestedOn: undefined }));
          },
        },
      ],
      disabled: busy,
      onSubmit: submitEnd,
    });
  }

  // 送出的結果優先；其次是只能退回的限制；都沒有時寫這個狀態接下來要做什麼
  const statusLine = result ?? (problem !== null ? { text: `現在只能退回這份同意書：${recheckText(problem)}。通過的選項已關閉。`, tone: 'warning' as const } : { text: step.detail });

  return (
    <InfoTemplate
      list={{ label: NAV_LABEL.desk, href: '/desk' }}
      crumb={shortUlid(header.id) ? `共有人同意書 ${shortUlid(header.id)}` : undefined}
      title="共有人同意書核對"
      owner={header.claimantOrgName ?? undefined}
      status={statusPresentation('coOwnerConsent', status)}
      statusLine={statusLine}
      sections={sections}
      aside={{
        facts: [
          { label: '類型', value: queueTypeLabel('co_owner_consent') },
          { label: '項目編號末碼', value: shortUlid(header.id) },
          { label: '登錄方組織', value: header.claimantOrgName ?? '—' },
          { label: '排進審核台', value: formatTaipeiDateTime(header.createdAt) },
          ...(header.resolvedAt ? [{ label: '結案時間', value: formatTaipeiDateTime(header.resolvedAt) }] : []),
        ],
        summary: [
          { label: '下一步', value: step.headline },
          { label: '由誰處理', value: step.owner },
        ],
      }}
      action={pendingReview ? { label: '送出判定', form: REVIEW_FORM, disabled: busy } : status === 'verified' ? { label: '記錄撤回同意', form: END_FORM, disabled: busy } : undefined}
      confirm={
        pending
          ? {
              open: true,
              ...confirmText(pending),
              // 退回與記錄撤回會讓同意書不計入門檻，用危險樣式
              tone: pending.form === 'end' || pending.verdict === 'reject' ? ('danger' as const) : undefined,
              cancelText: '返回修改',
              busy,
              error: modalError ?? undefined,
              onOk: () => void confirmNow(),
              onCancel: () => !busy && setPending(null),
            }
          : undefined
      }
    />
  );
}

export type CoOwnerConsentReviewPanelProps = { header: CoOwnerReviewHeader; preview: CoOwnerPreview; today: string; notice?: undefined } | { notice: string };

export default function CoOwnerConsentReviewPanel(props: CoOwnerConsentReviewPanelProps) {
  if (props.notice !== undefined) {
    return <InfoTemplate list={{ label: NAV_LABEL.desk, href: '/desk' }} title="共有人同意書核對" sections={[]} aside={{}} notice={props.notice} />;
  }
  return <Review header={props.header} preview={props.preview} today={props.today} />;
}
