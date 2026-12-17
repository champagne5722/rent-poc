// 修正建號的畫面文字與判斷（MIL-219 畫面段）。純函式與常數，沒有 I/O，前端與伺服器端都能匯入。
// 兩個畫面共用：審核台的核准與駁回（src/components/ownership/RekeyReview.tsx），
// 申請人在物件頁看狀態與補傳謄本（src/components/property/AnchorRekeyStatus.tsx）。
// 文字規則：每句 40 字以內。用 GLOSSARY.md 的詞。不提到任何別人，也不說明新建號有沒有人持有（ADR-0028 決議 1）。
// 通知與駁回文字待法務確認（MIL-62）。伺服器端給的固定文字（REKEY_*）在 messages.ts，不在這裡重寫。

import type { AnchorRekeyBlocker, AnchorRekeyKey, AnchorRekeyReview, PropertyAnchorRekey } from '../types';
import { REKEY_NEEDS_TRANSCRIPT_MESSAGE, REKEY_REJECT_DEFAULT_REASON } from './messages';

// ---------------------------------------------------------------------------
// 審核台

export const REKEY_DESK_TITLE = '審核修正建號';

export const REKEY_CARD_TITLES = {
  current: '現在的建號',
  claimed: '申請的新建號',
  transcript: '新謄本與已核對的資料',
  approve: '核准修正建號',
  reject: '駁回修正建號',
  result: '決定結果',
} as const;

export const REKEY_TRANSCRIPT_LABELS = {
  org: '申請組織',
  holder: '已核對的登記名義人（已遮罩）',
  file: '新謄本',
  missing: '申請人還沒補傳新謄本',
  auditNote: '每次開啟原檔都會留下稽核紀錄。',
} as const;

/** 核准前的兩項比對。營運者必須自己看過新謄本，兩項都勾才能送出。 */
export const REKEY_CHECK_LABELS = {
  key: '新謄本的建號就是申請的新建號',
  holder: '新謄本的登記名義人與已核對的登記名義人相同',
} as const;

export const REKEY_CHECK_ERRORS = {
  key: '核准前必須確認新謄本的建號就是申請的新建號。不符時請改按駁回',
  holder: '核准前必須確認登記名義人相同。不符時請改按駁回',
} as const;

export const REKEY_APPROVE_HINT = '兩項都確認之後才能核准。核准後物件的建號會改成申請的新建號。';
export const REKEY_APPROVE_BUTTON = '核准修正';
export const REKEY_REJECT_BUTTON = '駁回修正';
export const REKEY_BLOCKED_PREFIX = '現在不能核准，只能駁回';

export const REKEY_REASON_LABEL = '駁回原因（給申請人看）';
export const REKEY_REASON_NOTICE = '原因會原文顯示給申請人。不得寫別人的資料，也不得說明新建號為什麼不能用。';
// 固定寫在原因框下（MIL-263 段一）。只有審核台的營運者看得到，不給申請人看。「個案」是審核台的衝突個案
export const REKEY_REASON_DEFAULT_NOTICE = '新建號已有人持有或有開啟中的個案時，系統會改用預設文字。';
export const REKEY_REASON_LOCKED_NOTICE = '原因固定為預設文字，不能修改。這樣申請人看不出新建號為什麼不能用。';
export const REKEY_REASON_ID = 'rekey-reason';
export const REKEY_REASON_MAX = 200;

export { REKEY_REJECT_DEFAULT_REASON };

/**
 * 這兩種擋下原因成立時，資料庫會把駁回原因換成預設文字（migration 0030_properties 的 decide_anchor_rekey）：
 * 新建號已有人持有（key_in_use），或物件有開啟中的衝突個案（conflict_open）。
 * 擋下原因一次只回一個。其他原因排在前面時，畫面看不出這兩種是否也成立，所以不鎖原因框。
 */
export const REKEY_DEFAULT_REASON_BLOCKERS: readonly AnchorRekeyBlocker[] = ['key_in_use', 'conflict_open'];

/** 畫面把原因框鎖成預設文字。 */
export function rekeyReasonLocked(blocker: AnchorRekeyBlocker | null): boolean {
  return blocker !== null && REKEY_DEFAULT_REASON_BLOCKERS.includes(blocker);
}

/**
 * 駁回原因的檢查。規則與伺服器端的 validateRekeyReason 相同（src/lib/ownership/rekey.ts）：
 * 1 到 200 字，單行，不含證號或 6 位以上的連續數字。伺服器端的函式有 pg 依賴，前端不能匯入，所以這裡留一份，測試比對兩邊。
 * 通過回 null，不通過回錯誤文字。
 */
export function validateRekeyReasonText(raw: string | undefined): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return '駁回必須寫原因';
  const value = raw.trim();
  if (Array.from(value).length > REKEY_REASON_MAX) return `原因不得超過 ${REKEY_REASON_MAX} 字`;
  if (/[\x01-\x1f\x7f]/.test(value)) return '原因必須是單行文字';
  if (/[A-Za-z][12][0-9]{8}|[0-9]{6,}/.test(value)) return '原因不得含證號或 6 位以上的連續數字';
  return null;
}

/** 建號加分號，例如 `01234-000`。 */
export function rekeyBuildingText(key: AnchorRekeyKey): string {
  return `${key.building_no}-${key.sub_no}`;
}

/** 縣市、鄉鎮市區、段小段三個代碼是否相同。 */
export function sameRekeyLocation(a: AnchorRekeyKey, b: AnchorRekeyKey): boolean {
  return a.city_code === b.city_code && a.town_code === b.town_code && a.section_code === b.section_code;
}

/** 確認視窗與通知用的一行文字。營運者看得到代碼，所以帶代碼。 */
export function rekeyDeskKeyText(key: AnchorRekeyKey): string {
  return `${key.city_code} ${key.town_code} ${key.section_code} 建號 ${rekeyBuildingText(key)}`;
}

export type RekeyDeskMode =
  /** 項目開著，而且能核准。 */
  | 'decide'
  /** 項目開著，但核准被擋下，只能駁回。 */
  | 'reject_only'
  /** 項目已結案。 */
  | 'resolved';

export function rekeyDeskMode(item: { status: 'open' | 'resolved' }, rekey: Pick<AnchorRekeyReview, 'blocker'>): RekeyDeskMode {
  if (item.status !== 'open') return 'resolved';
  return rekey.blocker ? 'reject_only' : 'decide';
}

export type RekeyResolution = 'approved' | 'rejected' | 'superseded';

/** 結案結果。match 是核准，mismatch 是駁回，其他（例如被新的項目取代）是 superseded。 */
export function rekeyResolution(resolution: string | null): RekeyResolution {
  if (resolution === 'match') return 'approved';
  if (resolution === 'mismatch') return 'rejected';
  return 'superseded';
}

export const REKEY_RESOLUTION_TEXT: Record<RekeyResolution, string> = {
  approved: '已核准，物件的建號已更新',
  rejected: '已駁回，物件的建號維持原樣',
  superseded: '已被新的項目取代',
};

export const REKEY_NEXT_STEP = {
  review: { headline: '核對新謄本與申請的建號', owner: '平台營運者' },
  awaitingTranscript: { headline: '等待申請人補傳新謄本', owner: '申請人', detail: '補傳之前只能駁回。' },
  rejectOnly: { headline: '這個項目只能駁回', owner: '平台營運者' },
  approved: { headline: '已核准', owner: '平台營運者', detail: '物件的建號已更新，申請人已收到站內通知。' },
  rejected: { headline: '已駁回', owner: '申請人', detail: '申請人已收到站內通知，能修正後再送一次。' },
  superseded: { headline: '項目已被新的項目取代', owner: '平台營運者', detail: '不需要處理。' },
} as const;

// ---------------------------------------------------------------------------
// 確認視窗

export type RekeyDecisionDraft = { verdict: 'approve' } | { verdict: 'reject'; reason: string; reasonLocked: boolean };

export const REKEY_CONFIRM_TITLES = {
  approve: '確認核准修正建號',
  reject: '確認駁回修正建號',
} as const;

export const REKEY_CONFIRM_OK = {
  approve: '確認核准',
  reject: '確認駁回',
} as const;

export const REKEY_CONFIRM_FORM_ID = 'rekey-confirm-form';
export const REKEY_CONFIRM_ERROR_ID = 'rekey-confirm-error';
export const REKEY_DECISION_ERROR_ID = 'rekey-decision-error';

/** 確認視窗的說明。每一句都是事實，決定送出後不能更改。 */
export function rekeyConfirmLines(draft: RekeyDecisionDraft, keys: { current: string; claimed: string }): string[] {
  if (draft.verdict === 'approve') {
    return [
      '核准後，物件的建號會從現在的建號改成申請的新建號。',
      `現在的建號：${keys.current}`,
      `申請的新建號：${keys.claimed}`,
      '申請人會收到站內通知。',
      '決定送出後不能更改。',
    ];
  }
  return [
    `物件的建號維持 ${keys.current}。`,
    '申請人會讀到下列原因，並收到站內通知。',
    ...(draft.reasonLocked ? ['原因是預設文字，不採用你輸入的原因。'] : []),
    '申請人能修正後再送一次。',
    '決定送出後不能更改。',
  ];
}

export const REKEY_OUTCOME_MESSAGES = {
  approved: '已核准，物件的建號已更新。申請人已收到站內通知',
  rejected: '已駁回。申請人已收到站內通知',
  unchanged: '申請的建號與現在相同，什麼都沒改',
} as const;

export const REKEY_ALREADY_RESOLVED_MESSAGE = '這個項目已經決定過。畫面已更新為最新狀態';
export const REKEY_BLOCKED_REFRESH_NOTE = '畫面已更新，請依最新的說明處理';
export const REKEY_FORBIDDEN_MESSAGE = '只有平台營運者身分能決定。請從左上角切換身分後再試。';
export const REKEY_NOT_FOUND_MESSAGE = '找不到這個審核項目。請回審核台確認項目還在。';
export const REKEY_NETWORK_MESSAGE = '網路發生問題。請檢查連線後再送出一次。';

// ---------------------------------------------------------------------------
// 申請人（物件的建號區塊）

export const REKEY_APPLICANT_TEXT = {
  pendingTitle: '修正審核中',
  pendingNoTranscript: '還沒補傳新謄本',
  pendingWithTranscript: '平台核對後，結果會用站內通知告訴你。',
  pendingNoSecond: '審核結果出來之前，不能再送一筆修正。',
  claimedLabel: '申請的新建號',
  locationChanged: '縣市、鄉鎮市區或段小段也有修正',
  approvedTitle: '修正建號已核准',
  rejectedTitle: '修正建號未核准',
  rejectedReasonLabel: '原因',
  rejectedRetry: '你可以修正後重新送出。',
  decidedAtLabel: '決定時間',
  transcriptCardTitle: '補傳新謄本',
  transcriptFile: '已補傳的新謄本',
  transcriptReplace: '補傳的謄本有誤時，能換成新的檔案。',
  uploadButton: '選擇檔案',
  submitButton: '補傳新謄本',
  replaceButton: '換新謄本',
  uploadedMessage: '新謄本已補傳，等待平台審核',
  // 與 NOTICE_CATALOG 的 transcript_id_pii 現行標題相同（rekey-display.test.ts 檢查）。這個檔給畫面用，不能引入 node:crypto。
  consentTitleFallback: '謄本個資告知',
  consentNeeded: '同意個資告知後，才能補傳新謄本。',
  consentAgree: '同意並繼續',
  consentObject: '不同意',
  consentObjected: '你選了不同意，所以不能補傳新謄本。想補傳時，請再按「同意並繼續」。',
  consentAgreed: '你已同意個資告知。',
} as const;

export type RekeyApplicantView =
  /** 沒送過修正，或讀不到。 */
  | { kind: 'none' }
  | { kind: 'pending_needs_transcript'; message: string }
  | { kind: 'pending_has_transcript'; fileName: string | null }
  | { kind: 'approved'; decidedAt: string | null }
  | { kind: 'rejected'; reason: string; decidedAt: string | null };

/** 申請人看到的修正建號狀態。審核中不能再送第二筆修正，所以只有 none、approved、rejected 能送出修正。 */
export function rekeyApplicantView(rekey: PropertyAnchorRekey | null | undefined): RekeyApplicantView {
  if (!rekey) return { kind: 'none' };
  switch (rekey.status) {
    case 'pending':
      return rekey.has_transcript
        ? { kind: 'pending_has_transcript', fileName: rekey.transcript_file_name }
        : { kind: 'pending_needs_transcript', message: rekey.message ?? REKEY_NEEDS_TRANSCRIPT_MESSAGE };
    case 'approved':
      return { kind: 'approved', decidedAt: rekey.decided_at };
    case 'rejected':
      return { kind: 'rejected', reason: rekey.reject_reason ?? REKEY_REJECT_DEFAULT_REASON, decidedAt: rekey.decided_at };
    case 'none':
      return { kind: 'none' };
  }
}

/** 能不能再送一筆修正：審核中不能。 */
export function canSubmitRekey(view: RekeyApplicantView): boolean {
  return view.kind === 'none' || view.kind === 'approved' || view.kind === 'rejected';
}

/** 申請的新建號。縣市、鄉鎮市區、段小段與物件現在的不同時，加註有修正（申請人只讀得到代碼，沒有名稱）。 */
export function rekeyApplicantKeyText(claimed: AnchorRekeyKey, current: { city_code: string | null; town_code: string | null; section_code: string | null } | null): string {
  const building = `建號 ${rekeyBuildingText(claimed)}`;
  if (!current) return building;
  const same = claimed.city_code === current.city_code && claimed.town_code === current.town_code && claimed.section_code === current.section_code;
  return same ? building : `${building}（${REKEY_APPLICANT_TEXT.locationChanged}）`;
}

// ---------------------------------------------------------------------------
// 兩把鍵並排顯示用

export interface RekeyKeyNames {
  cityName: string | null;
  townName: string | null;
  sectionName: string | null;
  sectionSubName: string | null;
}

export interface RekeyKeyRow {
  key: 'city' | 'town' | 'section' | 'building';
  label: string;
  value: string;
}

/**
 * 一把鍵的四列：縣市、鄉鎮市區、段小段、建號。有名稱時顯示名稱，沒有時顯示代碼。
 * 審核項目只帶申請的新建號的名稱。現在的建號只有代碼，所以名稱只在上一層的代碼相同時才能借用。
 */
export function rekeyKeyRows(key: AnchorRekeyKey, names: RekeyKeyNames | null): RekeyKeyRow[] {
  const section = [names?.sectionName, names?.sectionSubName].filter(Boolean).join(' ');
  return [
    { key: 'city', label: '縣市', value: names?.cityName ?? key.city_code },
    { key: 'town', label: '鄉鎮市區', value: names?.townName ?? key.town_code },
    { key: 'section', label: '段小段', value: section || key.section_code },
    { key: 'building', label: '建號', value: rekeyBuildingText(key) },
  ];
}

/** 現在的建號能借用申請的新建號的哪些名稱：縣市相同才借縣市名稱，再相同才借鄉鎮市區，再相同才借段小段。 */
export function borrowedNames(current: AnchorRekeyKey, claimed: AnchorRekeyKey, claimedNames: RekeyKeyNames): RekeyKeyNames {
  const sameCity = current.city_code === claimed.city_code;
  const sameTown = sameCity && current.town_code === claimed.town_code;
  const sameSection = sameTown && current.section_code === claimed.section_code;
  return {
    cityName: sameCity ? claimedNames.cityName : null,
    townName: sameTown ? claimedNames.townName : null,
    sectionName: sameSection ? claimedNames.sectionName : null,
    sectionSubName: sameSection ? claimedNames.sectionSubName : null,
  };
}
