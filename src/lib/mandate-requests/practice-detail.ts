// 業者的申請詳情（MIL-210 畫面段）的純函式與固定文字：受託的租賃單位、委託人、擬約入口與擬約失敗的去向。沒有 I/O。
// 資料來自 page-load 的 `loadRequestDetail`（server component）。這裡只決定畫面顯示什麼、哪些入口開著。
// 不得顯示或暗示屋主有沒有打開連結，也不顯示共有人的人數或名單：資料段只回委託人自己的建號與權利範圍。

import { rightsScopeText } from '../contract-clauses';
import { creationBlockedNext, newCaseDialogHref, PROPERTY_LIST_HREF, type CreationBlockedNext } from '../property-case-entry';
import type { PracticeMandateRequest, PracticeRequestCase, PracticeRequestPrincipal, PracticeRequestUnit, PracticeRequestUnitMark } from '../types';
import { canEndRequest, practiceCanRespond, practiceLinkIsOpen } from './view';

export const UNITS_SECTION_TITLE = '受託的租賃單位';
export const UNITS_SECTION_DESCRIPTION = '這是屋主送出申請時交給你的租賃單位。建號與權利範圍只列委託人自己的部分。';
export const PARTIES_SECTION_TITLE = '委託人與管理人員';
export const RIGHTS_UNKNOWN_TEXT = '未核對';
export const BUILDING_NO_UNKNOWN_TEXT = '—';
export const PRINCIPAL_UNAVAILABLE_TEXT = '屋主還沒有同意資料告知，不能擬約。';
export const DRAFT_INVALID_TEXT = '這份申請已失效，不能擬約。';
export const DRAFT_NO_PERMISSION_TEXT = '只有組織的管理員與一般成員能擬約。';
export const MANAGEMENT_DRAFT_LABEL = '擬定委託管理合約';
export const MASTER_LEASE_DRAFT_LABEL = '擬定包租合約';
export const LETTING_DRAFT_LABEL = '擬定委託租賃合約';
export const OPEN_CASE_LABEL = '前往案件';
export const BACK_TO_REQUEST_LABEL = '回到申請';
export const DRAFT_FAILED_TEXT = '擬約失敗。請稍後再試。';
export const SOURCE_REQUEST_INVALID_CODE = 'source_request_invalid';
export const PRINCIPAL_UNAVAILABLE_CODE = 'request_principal_unavailable';

/** 申請的種類在擬約時對應的案件種類。 */
const CASE_KIND_OF = { management: 'management', master_lease: 'master_lease', letting_mandate: 'letting_mandate' } as const;

// 受託的租賃單位 -----------------------------------------------------------------------------------------------------

export interface RequestUnitRow {
  propertyId: string;
  name: string;
  address: string;
  /** 委託人的建號。沒有時是「—」。 */
  buildingNo: string;
  /** 委託人的權利範圍：全部、N分之M，讀不到是「未核對」。 */
  rightsText: string;
}

/** 受託的租賃單位逐列。建號與權利範圍依租賃單位 ID 對應，沒有對應時顯示未核對。 */
export function unitRows(units: readonly PracticeRequestUnit[], marks: readonly PracticeRequestUnitMark[]): RequestUnitRow[] {
  const byUnit = new Map(marks.map((mark) => [mark.rental_unit_id, mark]));
  // 業者自己新增的分租單位不是屋主交給業者的單位，也不能當包租與委託租賃的擬約標的（伺服端只接受申請原本涵蓋的單位，#1255）
  return units.filter((unit) => unit.added_by_practice !== true).map((unit) => {
    const mark = byUnit.get(unit.rental_unit_id);
    return {
      propertyId: unit.property_id,
      name: unit.name,
      address: unit.address,
      buildingNo: mark?.building_no || BUILDING_NO_UNKNOWN_TEXT,
      rightsText: mark?.rights ? rightsScopeText(mark.rights) : RIGHTS_UNKNOWN_TEXT,
    };
  });
}

/** 受託的租賃單位區塊顯示的條件：申請已接受或已完成，而且業者看得到租賃單位。 */
export function showUnitsSection(request: Pick<PracticeMandateRequest, 'status' | 'units'>): boolean {
  return (request.status === 'accepted' || request.status === 'completed') && request.units.length > 0;
}

// 擬約入口 -----------------------------------------------------------------------------------------------------------

/**
 * 擬約入口的狀態：
 * - none：不是已接受的申請，沒有擬約入口。
 * - invalid：申請已接受，但業者看不到任何租賃單位（申請失效、屋主賣掉房子）。
 * - no_permission：身分不能擬約（viewer）。
 * - principal_unavailable：讀不到委託人（屋主還沒有同意告知）。
 * - ready：能擬約。
 */
export type DraftState = 'none' | 'invalid' | 'no_permission' | 'principal_unavailable' | 'ready';

export const DRAFT_STATE_TEXT: Readonly<Record<Exclude<DraftState, 'none' | 'ready'>, string>> = {
  invalid: DRAFT_INVALID_TEXT,
  no_permission: DRAFT_NO_PERMISSION_TEXT,
  principal_unavailable: PRINCIPAL_UNAVAILABLE_TEXT,
};

export interface DraftInput {
  request: Pick<PracticeMandateRequest, 'status' | 'units'>;
  /** 身分能擬約（admin、staff）。 */
  canDraft: boolean;
  principal: PracticeRequestPrincipal;
}

export function draftState({ request, canDraft, principal }: DraftInput): DraftState {
  if (request.status !== 'accepted') return 'none';
  if (request.units.length === 0) return 'invalid';
  if (!canDraft) return 'no_permission';
  if (principal.access === 'unavailable') return 'principal_unavailable';
  return 'ready';
}

/** 已經建立的案件：終止的（aborted）不算，之後還能再擬約。清單是新的在前。 */
const isOpenCase = (kase: PracticeRequestCase): boolean => kase.state !== 'aborted';

export interface ManagementEntry {
  state: DraftState;
  /** 已有的委託管理案件。有的話顯示「前往案件」，不再顯示建立按鈕。 */
  caseId: string | null;
}

/** 委託管理申請的擬約入口。其他種類回 none。申請已完成時，只有前往案件的連結。 */
export function managementEntry(input: DraftInput & { request: Pick<PracticeMandateRequest, 'kind' | 'status' | 'units'>; cases: readonly PracticeRequestCase[] }): ManagementEntry {
  if (input.request.kind !== 'management') return { state: 'none', caseId: null };
  const caseId = input.cases.find((kase) => kase.case_kind === CASE_KIND_OF.management && isOpenCase(kase))?.id ?? null;
  if (caseId) return { state: input.request.status === 'accepted' ? draftState(input) : 'none', caseId };
  return { state: draftState(input), caseId: null };
}

export interface MasterLeaseEntry {
  /** 整個區塊的狀態。invalid、no_permission、principal_unavailable 時，逐單位沒有「擬定包租合約」。 */
  state: DraftState;
  rows: Array<RequestUnitRow & { caseId: string | null; draftHref: string | null }>;
}

/** 住宅包租申請：逐租賃單位一列，各自擬定包租合約。已有案件的單位改顯示「前往案件」。其他種類回 none 與空陣列。 */
export function masterLeaseEntry(
  input: DraftInput & { request: Pick<PracticeMandateRequest, 'id' | 'kind' | 'status' | 'units'>; cases: readonly PracticeRequestCase[]; marks: readonly PracticeRequestUnitMark[] },
): MasterLeaseEntry {
  if (input.request.kind !== 'master_lease') return { state: 'none', rows: [] };
  const state = draftState(input);
  const rows = unitRows(input.request.units, input.marks).map((row) => {
    const caseId = input.cases.find((kase) => kase.case_kind === CASE_KIND_OF.master_lease && kase.property_id === row.propertyId && isOpenCase(kase))?.id ?? null;
    return { ...row, caseId, draftHref: state === 'ready' && caseId === null ? newCaseDialogHref(row.propertyId, 'master_lease', input.request.id) : null };
  });
  return { state, rows };
}

export interface LettingEntry {
  state: DraftState;
  rows: Array<RequestUnitRow & { caseId: string | null; unitId: string; canDraft: boolean }>;
}

/** 委託租賃申請：逐租賃單位一列，各自擬定委託租賃合約（#855）。已有案件的單位改顯示「前往案件」。 */
export function lettingEntry(
  input: DraftInput & { request: Pick<PracticeMandateRequest, 'kind' | 'status' | 'units'>; cases: readonly PracticeRequestCase[]; marks: readonly PracticeRequestUnitMark[] },
): LettingEntry {
  if (input.request.kind !== 'letting_mandate') return { state: 'none', rows: [] };
  const state = draftState(input);
  const unitIdOf = new Map(input.request.units.filter((unit) => unit.added_by_practice !== true).map((unit) => [unit.property_id, unit.rental_unit_id]));
  const rows = unitRows(input.request.units, input.marks).map((row) => {
    const caseId = input.cases.find((kase) => kase.case_kind === CASE_KIND_OF.letting_mandate && kase.property_id === row.propertyId && isOpenCase(kase))?.id ?? null;
    return { ...row, caseId, unitId: unitIdOf.get(row.propertyId) ?? '', canDraft: state === 'ready' && caseId === null };
  });
  return { state, rows };
}

// 擬約失敗 -----------------------------------------------------------------------------------------------------------

export interface DraftFailure {
  message: string;
  /** 申請的狀態可能已改變，畫面要重新載入申請。 */
  reloads: boolean;
  next: CreationBlockedNext | null;
}

/**
 * POST /api/contracts 回 409 時的畫面反應。
 * source_request_invalid 與 request_principal_unavailable：顯示伺服端的固定訊息，並提供「回到申請」，同時重新載入申請。
 * 其餘的碼沿用 creationBlockedNext。伺服端的原因文字照原文顯示，畫面不顯示錯誤碼。
 */
export function draftFailure(code: string | undefined, serverMessage: string | undefined, requestId: string): DraftFailure {
  const message = serverMessage || DRAFT_FAILED_TEXT;
  if (code === SOURCE_REQUEST_INVALID_CODE || code === PRINCIPAL_UNAVAILABLE_CODE) {
    return { message, reloads: true, next: { href: `/requests/${requestId}`, label: BACK_TO_REQUEST_LABEL } };
  }
  switch (code) {
    case 'property_not_verified':
      return { message, reloads: false, next: { href: PROPERTY_LIST_HREF, label: '前往物件列表' } };
    case 'practice_entity_not_verified':
    case 'no_signable_manager':
    case 'no_signable_broker':
    case 'host_org_not_allowed':
      return { message, reloads: false, next: creationBlockedNext(code, '') };
    default:
      return { message, reloads: false, next: null };
  }
}

// 申請詳情的動作與主要內容 -------------------------------------------------------------------------------------------

/** 「下一步」有沒有委託管理的擬約入口。讀不到委託人時按鈕停用，仍然顯示。 */
export function hasManagementEntry(entry: ManagementEntry): boolean {
  return entry.caseId !== null || entry.state === 'ready' || entry.state === 'principal_unavailable';
}

export interface PracticeActions {
  /** 重新產生連結。 */
  reissue: boolean;
  /** 接受與不接受。 */
  respond: boolean;
  /** 擬定委託管理合約，或前往已有的案件。 */
  draft: boolean;
  /** 結束申請。 */
  end: boolean;
}

/**
 * 業者在申請詳情「下一步」看到哪些動作。只看狀態與身分，不看屋主有沒有打開或綁定連結。
 * 這裡只決定畫面，權限與狀態由各 route 與資料庫函式再檢查。
 */
export function practiceActions(input: {
  status: PracticeMandateRequest['status'];
  isAdmin: boolean;
  /** 身分能重新產生連結（admin、staff）。 */
  canReissueLink: boolean;
  hasDraftEntry: boolean;
}): PracticeActions {
  const reissue = input.canReissueLink && practiceLinkIsOpen(input);
  const respond = input.isAdmin && practiceCanRespond(input);
  const rest = !reissue && !respond;
  return { reissue, respond, draft: rest && input.hasDraftEntry, end: input.isAdmin && canEndRequest(input) };
}

export interface PracticeMainSections {
  /** 代填的物件資料。 */
  draft: boolean;
  /** 受託的租賃單位。 */
  units: boolean;
  /** 委託人與管理人員。 */
  parties: boolean;
}

/** 申請詳情的主要內容。接受之前是代填資料，接受之後是租賃單位與委託人。三項都沒有時，申請資訊占滿寬度。 */
export function practiceMainSections(request: Pick<PracticeMandateRequest, 'status' | 'accepted_at' | 'units'>): PracticeMainSections {
  if (request.accepted_at === null) return { draft: true, units: false, parties: false };
  return { draft: false, units: showUnitsSection(request), parties: request.status === 'accepted' || request.status === 'completed' };
}
