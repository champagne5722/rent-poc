'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { submitNoticePhase, type NoticeAnswer, type PrincipalNoticeState, type SubmitNoticePhase } from '@/lib/mandate-requests/principal-notice';
import {
  canPickUnit,
  ownerEffectiveStep,
  ownerRequestScreen,
  ownerSteps,
  ownerSubmitState,
  propertyIdOfUnit,
  showsOwnerSteps,
  showsTranscriptStep,
  unitChoices,
} from '@/lib/mandate-requests/owner-steps';
import {
  confirmDraft,
  endRequest,
  fetchOwnerRequest,
  fetchUnitOptions,
  submitRequest,
  withdrawRequest,
  type TranscriptOutcome,
} from '@/lib/mandate-requests/owner-flow-client';
import { ENDED_TEXT, SUBMITTED_TEXT, WITHDRAWN_TEXT } from '@/lib/mandate-requests/owner-flow-texts';
import { hasNoticeVersion } from '@/lib/labels/consent-notice-labels';
import type { OwnerMandateRequest, OwnerUnitOptions } from '@/lib/types';

// 屋主確認與送出申請的狀態與動作（MIL-206、MIL-224、MIL-210、#1538）。
// 舊的後台申請詳情（OwnerRequestFlow）與屋主連結頁的官方版畫面共用，這裡沒有畫面元件：
// 狀態一律用 API 回傳的 status，不算日期。提示訊息（成功、失敗）經 notify 交給各自的畫面，二次確認也由各自的畫面提供。

export interface FlowNotify {
  success: (text: string) => void;
  error: (text: string) => void;
}

export interface OwnerRequestFlowOptions {
  request: OwnerMandateRequest;
  /** 租賃單位的選單與每個單位的狀態。null 表示還沒載入，這裡自己讀。 */
  options: OwnerUnitOptions | null;
  /** 申請的內容改變後呼叫（確認代填資料、送出、收回、結束），父層更新畫面。 */
  onChange: (request: OwnerMandateRequest) => void;
  canConsent: boolean;
  initialNotice?: { state: PrincipalNoticeState | null; answer?: NoticeAnswer };
  notify: FlowNotify;
}

export interface ConfirmedInfo {
  existing: boolean;
  transcript: TranscriptOutcome;
}

export function useOwnerRequestFlow({ request, options, onChange, canConsent, initialNotice, notify }: OwnerRequestFlowOptions) {
  // 自己讀到的選單記著它是對照哪一份 props 讀的。父層重新載入、傳進新的 options 後，改用新的
  const [fetched, setFetched] = useState<{ source: OwnerUnitOptions | null; value: OwnerUnitOptions } | null>(null);
  const [picked, setPicked] = useState<string[]>(() => (request.confirmed_unit_id ? [request.confirmed_unit_id] : []));
  const [confirming, setConfirming] = useState<'agree' | 'decline' | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedInfo | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [noticePhase, setNoticePhase] = useState<SubmitNoticePhase>(() =>
    submitNoticePhase({ canConsent, state: initialNotice?.state ?? null, loadFailed: false, answer: initialNotice?.answer ?? 'none' }),
  );
  // 加一就讓告知區塊重新讀告知狀態（送出得到 409 時）
  const [noticeReload, setNoticeReload] = useState(0);

  const loadOptions = useCallback(async () => {
    const next = await fetchUnitOptions();
    if (next) setFetched({ source: options, value: next });
  }, [options]);

  // 父層沒給選單時（登入前連結頁綁定之後），自己讀一次
  useEffect(() => {
    if (options !== null) return;
    let cancelled = false;
    void fetchUnitOptions().then((next) => {
      if (!cancelled && next) setFetched({ source: null, value: next });
    });
    return () => {
      cancelled = true;
    };
  }, [options]);

  const current = fetched && fetched.source === options ? fetched.value : options;
  const states = current?.states ?? null;
  const choices = useMemo(() => (current ? unitChoices(current.groups, current.states) : []), [current]);
  const optionsLoading = current === null;
  const step = ownerEffectiveStep(request, states);
  const stepsView = showsOwnerSteps(request.status) ? ownerSteps(request, states) : null;
  const pickableIds = useMemo(() => new Set(choices.filter(canPickUnit).map((choice) => choice.unitId)), [choices]);
  // 只有能送出的租賃單位算已選。選單重新載入後，不能選的單位自動退出
  const pickedUnits = picked.filter((id) => pickableIds.has(id));
  const screen = ownerRequestScreen(request.status);
  const hasDraft = request.draft !== null;
  const draftConfirmed = request.confirmed_unit_id !== null || confirmed !== null;
  const transcriptPropertyId = current ? propertyIdOfUnit(current.groups, request.confirmed_unit_id) : null;
  const showTranscript = showsTranscriptStep({ status: request.status, step, propertyId: transcriptPropertyId });
  const waitingForDraft = hasDraft && !draftConfirmed;
  const submitState = ownerSubmitState({ step, pickedCount: pickedUnits.length, noticePhase });

  const refreshRequest = async () => {
    const next = await fetchOwnerRequest(request.id);
    if (next) onChange(next);
  };

  const reloadAll = () => Promise.all([loadOptions(), refreshRequest()]);

  const confirmDraftAs = async (consent: 'agree' | 'decline') => {
    // 沒有告知版本時不送
    if (!hasNoticeVersion(request.consent_notice?.version)) return;
    setConfirming(consent);
    setConfirmError(null);
    try {
      const outcome = await confirmDraft(request.id, consent, request.consent_notice?.version);
      if (!outcome) return;
      if (outcome.kind === 'stale') {
        // 告知已更新：重新讀申請，畫面換成新的告知，再顯示固定文字。不自動重送
        await refreshRequest();
        setConfirmError(outcome.message);
        return;
      }
      if (outcome.kind === 'failed') {
        setConfirmError(outcome.message);
        return;
      }
      const unitId = outcome.unitId;
      if (unitId) setPicked((previous) => (previous.includes(unitId) ? previous : [...previous, unitId]));
      setConfirmed({ existing: outcome.existing, transcript: outcome.transcript });
      await reloadAll();
    } finally {
      setConfirming(null);
    }
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const outcome = await submitRequest(request.id, pickedUnits);
      if (outcome.kind === 'ok') {
        notify.success(SUBMITTED_TEXT);
        onChange(outcome.request);
        return;
      }
      setSubmitError(outcome.message);
      // 別的視窗改過告知的同意：重新讀告知狀態並顯示告知區塊
      if (outcome.kind === 'notice_required') setNoticeReload((key) => key + 1);
      // 物件還沒成立：重讀進度與選單，已選的單位清掉
      if (outcome.kind === 'not_established') {
        setPicked([]);
        await reloadAll();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const withdraw = async () => {
    setWithdrawing(true);
    try {
      const outcome = await withdrawRequest(request.id);
      if (outcome.kind === 'failed') {
        notify.error(outcome.message);
        return;
      }
      notify.success(WITHDRAWN_TEXT);
      onChange(outcome.request);
    } finally {
      setWithdrawing(false);
    }
  };

  const end = async () => {
    setEnding(true);
    try {
      const outcome = await endRequest(request.id);
      if (outcome.kind === 'failed') {
        notify.error(outcome.message);
        if (outcome.reload) await refreshRequest();
        return;
      }
      notify.success(ENDED_TEXT);
      onChange(outcome.request);
    } finally {
      setEnding(false);
    }
  };

  const togglePicked = (unitId: string, checked: boolean) => setPicked((previous) => (checked ? [...previous, unitId] : previous.filter((id) => id !== unitId)));

  return {
    choices,
    optionsLoading,
    step,
    stepsView,
    screen,
    hasDraft,
    draftConfirmed,
    waitingForDraft,
    transcriptPropertyId,
    showTranscript,
    pickedUnits,
    togglePicked,
    confirming,
    confirmed,
    confirmError,
    confirmDraft: confirmDraftAs,
    submitting,
    submitError,
    submit,
    submitState,
    withdrawing,
    withdraw,
    ending,
    end,
    noticeReload,
    setNoticePhase,
    refreshRequest,
    reloadAll,
  };
}
