// 物件成立才能送出申請（MIL-224 畫面段）的純函式：步驟、選單狀態、固定文字與工作台提示。沒有 I/O。
// 步驟的位置來自資料段的 progress，不在元件裡自己判斷。
// 核對中、被個案擋住與已核對但物件未成立，屋主看到的字一樣（ADR-0028 決議 1）。業者端不得匯入這個檔。

import type { OwnerMandateRequest, OwnerRequestStep, PropertyGroup, UnitOptionState } from '../types';
import { noticeAllowsSubmit, submitNoticeHint, type SubmitNoticePhase } from './principal-notice';
import { unitOptions, type NextStepView, type UnitOption } from './view';

/** 平台核對的目標時間。這是目標，不是承諾。待法務確認。 */
export const REVIEW_TARGET_TEXT = '核對的目標時間是 1 個工作日';

export type OwnerStepKey = 'register' | 'review' | 'submit';
export type OwnerStepState = 'wait' | 'process' | 'finish' | 'error';

export interface OwnerStepItem {
  key: OwnerStepKey;
  title: string;
  state: OwnerStepState;
  /** 這一步現在的狀況。還沒輪到的步驟可以是空字串。 */
  note: string;
}

export const OWNER_STEP_TITLES: Readonly<Record<OwnerStepKey, string>> = {
  register: '登錄物件並交謄本',
  review: '平台核對',
  submit: '送出申請',
};

type States = Readonly<Record<string, UnitOptionState>> | null;

/**
 * 沒有代填資料的申請，資料段回 not_confirmed，畫面用選單的狀態補判斷：
 * 有能送出的租賃單位就是 ready_to_submit，其餘取最接近送出的一步。
 * 選單還沒載入（states 是 null）時維持資料段的值。
 */
export function ownerEffectiveStep(request: Pick<OwnerMandateRequest, 'progress' | 'draft'>, states: States): OwnerRequestStep | null {
  const { progress } = request;
  if (progress !== 'not_confirmed' || request.draft !== null || states === null) return progress;
  const values = Object.values(states);
  if (values.includes('submittable')) return 'ready_to_submit';
  if (values.includes('in_review')) return 'under_review';
  if (values.includes('not_passed')) return 'not_passed';
  if (values.includes('no_transcript')) return 'confirmed_awaiting_transcript';
  return progress;
}

const WAIT_SUBMIT_NOTE = '核對通過後，才能送出申請。';

const STEP_NOTES: Record<OwnerRequestStep, ReadonlyArray<readonly [OwnerStepState, string]>> = {
  not_confirmed: [
    ['process', '先確認業者代填的資料，再上傳謄本。'],
    ['wait', ''],
    ['wait', ''],
  ],
  confirmed_awaiting_transcript: [
    ['process', '資料已確認。請上傳謄本。'],
    ['wait', ''],
    ['wait', ''],
  ],
  under_review: [
    ['finish', '謄本已送出。'],
    ['process', `平台核對中。${REVIEW_TARGET_TEXT}。`],
    ['wait', WAIT_SUBMIT_NOTE],
  ],
  not_passed: [
    ['finish', '謄本已送出。'],
    ['error', '核對沒通過。請修正後重新送出謄本。'],
    ['wait', WAIT_SUBMIT_NOTE],
  ],
  ready_to_submit: [
    ['finish', '謄本已送出。'],
    ['finish', '核對通過，物件已成立。'],
    ['process', '選租賃單位，再送出申請。'],
  ],
  submitted: [
    ['finish', '謄本已送出。'],
    ['finish', '核對通過，物件已成立。'],
    ['finish', '申請已送出。'],
  ],
};

const STEP_KEYS: readonly OwnerStepKey[] = ['register', 'review', 'submit'];

export interface OwnerStepsView {
  step: OwnerRequestStep;
  items: OwnerStepItem[];
}

/** 連結頁與申請詳情的三個步驟。連結已失效（progress 是 null）時回 null，畫面不顯示步驟。 */
export function ownerSteps(request: Pick<OwnerMandateRequest, 'progress' | 'draft'>, states: States): OwnerStepsView | null {
  const step = ownerEffectiveStep(request, states);
  if (step === null) return null;
  const items = STEP_NOTES[step].map(([state, note], index): OwnerStepItem => {
    const key = STEP_KEYS[index];
    return { key, title: OWNER_STEP_TITLES[key], state, note };
  });
  return { step, items };
}

/** 待屋主確認的申請，申請詳情頂端的「下一步」。依步驟寫誰要做什麼。其他狀態仍用 ownerNextStep。 */
export function ownerPendingNextStep(step: OwnerRequestStep | null): NextStepView {
  switch (step) {
    case 'under_review':
      return { headline: '等平台核對謄本', owner: '平台', detail: `核對通過後，會用站內通知告訴你。${REVIEW_TARGET_TEXT}。`, tone: 'progress' };
    case 'not_passed':
      return { headline: '修正後重新送出謄本', owner: '你', detail: '核對沒通過。請依下方的訊息修正。', tone: 'warning' };
    case 'confirmed_awaiting_transcript':
      return { headline: '上傳謄本', owner: '你', detail: '平台核對通過後，才能送出申請。', tone: 'progress' };
    case 'ready_to_submit':
      return { headline: '選租賃單位並送出申請', owner: '你', detail: '送出前，業者看不到你選的租賃單位。送出後，業者接受前你能收回。', tone: 'progress' };
    default:
      return { headline: '確認資料並上傳謄本', owner: '你', detail: '平台核對通過後，才能送出申請。', tone: 'progress' };
  }
}

/** 送出申請的按鈕停用時，旁邊的說明。能送出或已送出時回 null。 */
export function submitBlockedText(step: OwnerRequestStep | null): string | null {
  switch (step) {
    case 'under_review':
      return `平台核對通過後，才能送出申請。${REVIEW_TARGET_TEXT}。`;
    case 'not_passed':
      return '核對沒通過。請修正後重新送出謄本。核對通過後，才能送出申請。';
    case 'confirmed_awaiting_transcript':
      return '請先上傳謄本。平台核對通過後，才能送出申請。';
    case 'not_confirmed':
      return '請先確認資料並上傳謄本。平台核對通過後，才能送出申請。';
    default:
      return null;
  }
}

export interface UnitChoice extends UnitOption {
  /** 選單沒有這個租賃單位的狀態時是 null，當作不能選。 */
  state: UnitOptionState | null;
  /** 不能選時的一句說明。能選時是 null。 */
  reason: string | null;
  /** 租賃單位所在的物件列 ID。登錄申請頁的網址用它。 */
  propertyId: string;
  /** 屋主要自己動手（交謄本或修正後重送）才能繼續。核對中只能等，不需要動作。 */
  needsAction: boolean;
}

const UNIT_STATE_REASON: Record<Exclude<UnitOptionState, 'submittable'>, string> = {
  in_review: `平台核對中，通過後才能選。${REVIEW_TARGET_TEXT}。`,
  not_passed: '核對沒通過。請修正後重新送出謄本。',
  no_transcript: '還沒交謄本。請先上傳謄本。',
};

/** 選單的每個租賃單位加上狀態與不能選的說明。只有 submittable 能選。 */
export function unitChoices(groups: readonly PropertyGroup[], states: Readonly<Record<string, UnitOptionState>>): UnitChoice[] {
  const propertyIds = new Map(groups.flatMap((group) => group.units.map((unit) => [unit.rental_unit_id, unit.id] as const)));
  return unitOptions(groups).map((option) => {
    const state = states[option.unitId] ?? null;
    return {
      ...option,
      state,
      reason: state === null || state === 'submittable' ? null : UNIT_STATE_REASON[state],
      propertyId: propertyIds.get(option.unitId) ?? '',
      needsAction: state === 'not_passed' || state === 'no_transcript',
    };
  });
}

export const canPickUnit = (choice: Pick<UnitChoice, 'state'>): boolean => choice.state === 'submittable';

/** 屋主確認的租賃單位所在的物件列 ID。謄本的讀取與上傳都用這個 ID。找不到時回 null。 */
export function propertyIdOfUnit(groups: readonly PropertyGroup[], unitId: string | null): string | null {
  if (unitId === null) return null;
  for (const group of groups) {
    const unit = group.units.find((u) => u.rental_unit_id === unitId);
    if (unit) return unit.id;
  }
  return null;
}

/** 連結已過期時屋主看到的說明。屋主有物件或登錄申請時，多說一句它們還在。不提業者以外的任何資訊。 */
export function linkExpiredText(hasRegisteredUnits: boolean): { title: string; description: string } {
  return {
    title: '申請連結已過期',
    description: hasRegisteredUnits ? '你登錄的物件與登錄申請都還在。請向業者再要一個新的連結。' : '請向業者再要一個新的連結。',
  };
}

export interface OwnerRequestReminder {
  requestId: string;
  /** 物件已成立，能送出了。 */
  ready: boolean;
  headline: string;
  detail: string;
  /** 「前往申請」按鈕的可存取名稱。同畫面有多張提示時，用業者與申請種類區分。 */
  actionLabel: string;
}

/** 工作台的提示：還沒送出而且連結有效的申請。連結失效的申請不提示。順序照輸入。 */
export function ownerRequestReminders(requests: readonly OwnerMandateRequest[]): OwnerRequestReminder[] {
  return requests
    .filter((request) => request.status === 'pending_owner')
    .map((request) => {
      const name = `「${request.practice.name}」的${request.kind_label}`;
      const ready = request.progress === 'ready_to_submit';
      return {
        requestId: request.id,
        ready,
        actionLabel: `前往申請，${name}`,
        headline: ready ? '物件已成立，能送出申請了' : `${name}還沒送出`,
        detail: ready ? `回到${name}，選租賃單位並送出。` : (submitBlockedText(request.progress) ?? `回到${name}，確認資料並送出。`),
      };
    });
}

// 申請頁的畫面（MIL-206、MIL-210、MIL-224 畫面段） -------------------------------------------------------------------

/** 屋主的申請頁：fill 是確認資料、選租賃單位並送出；expired 是連結過期的說明；submitted 是已送出的申請內容。 */
export type OwnerRequestScreen = 'fill' | 'expired' | 'submitted';

export function ownerRequestScreen(status: OwnerMandateRequest['status']): OwnerRequestScreen {
  if (status === 'pending_owner') return 'fill';
  return status === 'expired' ? 'expired' : 'submitted';
}

/** 三個步驟的步驟條：填寫中與等業者接受時顯示。 */
export function showsOwnerSteps(status: OwnerMandateRequest['status']): boolean {
  return status === 'pending_owner' || status === 'pending_practice';
}

/** 上傳謄本的區塊：代填資料確認後，到平台核對通過為止。propertyId 是確認的租賃單位所在的物件列，找不到時是 null。 */
export function showsTranscriptStep(input: { status: OwnerMandateRequest['status']; step: OwnerRequestStep | null; propertyId: string | null }): boolean {
  if (input.status !== 'pending_owner' || input.propertyId === null) return false;
  return input.step === 'confirmed_awaiting_transcript' || input.step === 'under_review' || input.step === 'not_passed';
}

/** 物件已成立、已同意告知，只差沒選租賃單位時，「送出申請」停用的原因（#1699）。 */
export const SUBMIT_PICK_UNIT_HINT = '請先選擇至少一個租賃單位，才能送出申請。';

export interface OwnerSubmitState {
  /** 顯示「申請送出者資料告知」。 */
  showNotice: boolean;
  /** 「送出申請」停用。 */
  disabled: boolean;
  /** 停用的原因。沒有要說明的是 null。 */
  hint: string | null;
}

/**
 * 「送出申請」能不能按：選了能送出的租賃單位，而且同意了告知。
 * 到送出那一步，或已選租賃單位時，才顯示告知。說明先寫步驟的原因，再寫告知的原因，最後寫沒選租賃單位。
 * 租賃單位清單還在載入時（optionsLoading）不寫沒選的原因：預選的單位要等清單載入後才算已選，先寫會閃過錯的說明。按鈕照樣停用。
 * 伺服器有自己的完整檢查（submit route 與 registry.submit_mandate_request），這裡只決定畫面。
 */
export function ownerSubmitState(input: { step: OwnerRequestStep | null; pickedCount: number; noticePhase: SubmitNoticePhase; optionsLoading?: boolean }): OwnerSubmitState {
  const nothingPicked = input.pickedCount === 0;
  const showNotice = input.step === 'ready_to_submit' || !nothingPicked;
  const blockedText = nothingPicked ? submitBlockedText(input.step) : null;
  const noticeHint = showNotice ? submitNoticeHint(input.noticePhase) : null;
  const needsPick = nothingPicked && input.step === 'ready_to_submit' && !input.optionsLoading;
  return {
    showNotice,
    disabled: nothingPicked || (showNotice && !noticeAllowsSubmit(input.noticePhase)),
    hint: blockedText ?? noticeHint ?? (needsPick ? SUBMIT_PICK_UNIT_HINT : null),
  };
}
