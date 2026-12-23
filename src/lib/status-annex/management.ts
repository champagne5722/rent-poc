// 委託管理標的現況確認書（MIL-238，公告應記載事項第八點第一項的附件）。
// 項目照公告附件的 12 項。沿用現況確認附件的列形狀與備註字數上限，狀態用字依項目不同：
// 「有無違建」的正常是「無」，「滲漏水」的有瑕疵是「有」。純資料與純函式，沒有 fs，client 端也能引用。
// 改項目時把 MANAGEMENT_STATUS_ANNEX_VERSION 加一，已存的內容不回溯。

import { closesManagementBlanks } from '../management-notice';
import type { TemplateBinding } from '../types';
import { STATUS_ANNEX_NOTE_MAX, STATUS_ANNEX_STATUS_LABELS, STATUS_ANNEX_UNFILLED_LABEL } from './items';
import type { StatusAnnex, StatusAnnexStatus } from './types';

/** 委託管理現況確認書的項目清單版本。與租賃的現況確認附件分開編版。 */
export const MANAGEMENT_STATUS_ANNEX_VERSION = 1;

/**
 * 範本 v5 起，現況確認書備註的字數上限。公告要求記載的內容（建物格局、車位種類編號、管理費金額、附屬設備清單）
 * 一項常常超過 30 字；200 字約是一項 12 行，附件表格接到下一頁也放得下。
 */
export const MANAGEMENT_STATUS_ANNEX_NOTE_MAX = 200;

/** 這份合約的現況確認書備註字數上限：範本 v5 起 200 字，之前維持 30 字（已建立的合約版面不變）。 */
export function managementStatusAnnexNoteMax(binding?: TemplateBinding): number {
  return binding && closesManagementBlanks(binding) ? MANAGEMENT_STATUS_ANNEX_NOTE_MAX : STATUS_ANNEX_NOTE_MAX;
}

export interface ManagementStatusAnnexItemDef {
  /** 項目識別字，也是列的 id。 */
  id: string;
  /** 對應公告附件的項次。 */
  point: number;
  label: string;
  /** 各狀態在這個項目的用字。沒有 defect 的項目不能選「有瑕疵」。 */
  statusLabels: { normal: string; defect?: string; not_applicable: string };
  /** 範本 v5 起（#1313），選正常狀態時必須寫內容（公告要求記載建物格局、車位、規約、管理費、附屬設備的內容）。 */
  contentRequiredWhenNormal?: boolean;
}

export const MANAGEMENT_STATUS_ANNEX_ITEMS: readonly ManagementStatusAnnexItemDef[] = [
  { id: 'illegal_structure', point: 1, label: '未登記之改建、增建、加建或違建', statusLabels: { normal: '無', defect: '有', not_applicable: '不適用' } },
  { id: 'layout', point: 2, label: '建物型態與現況格局', statusLabels: { normal: '已記載', not_applicable: '不適用' }, contentRequiredWhenNormal: true },
  { id: 'parking', point: 3, label: '車位種類、編號與權狀', statusLabels: { normal: '已記載', not_applicable: '無車位' }, contentRequiredWhenNormal: true },
  { id: 'fire_safety', point: 4, label: '住宅用火災警報器與消防設施', statusLabels: { normal: '已設置', defect: '未設置', not_applicable: '不適用' } },
  { id: 'leak', point: 5, label: '滲漏水', statusLabels: { normal: '無', defect: '有', not_applicable: '不適用' } },
  { id: 'radiation', point: 6, label: '輻射屋檢測', statusLabels: { normal: '無異常', defect: '有異常', not_applicable: '未檢測' } },
  { id: 'chloride', point: 7, label: '海砂屋（氯離子含量）檢測', statusLabels: { normal: '未超過', defect: '超過', not_applicable: '未檢測' } },
  { id: 'unnatural_death', point: 8, label: '非自然死亡之情事', statusLabels: { normal: '無', defect: '有', not_applicable: '不知道' } },
  { id: 'water_supply', point: 9, label: '供水及排水', statusLabels: { normal: '正常', defect: '不正常', not_applicable: '不適用' } },
  { id: 'bylaws', point: 10, label: '公寓大廈規約或住戶應遵行事項', statusLabels: { normal: '已記載', not_applicable: '無規約' }, contentRequiredWhenNormal: true },
  { id: 'fees', point: 11, label: '管理費與停車位管理費', statusLabels: { normal: '已記載', defect: '有積欠', not_applicable: '無管理委員會' }, contentRequiredWhenNormal: true },
  { id: 'equipment', point: 12, label: '附屬設備項目', statusLabels: { normal: '已記載', not_applicable: '無附屬設備' }, contentRequiredWhenNormal: true },
];

const ITEM_BY_ID = new Map(MANAGEMENT_STATUS_ANNEX_ITEMS.map((item) => [item.id, item]));

/** 預設內容：每一項都尚未填狀態，標籤與版本在此快照。範本 v5 的規則由範本版本決定，不動清單版本。 */
export function defaultManagementStatusAnnex(): StatusAnnex {
  return {
    version: MANAGEMENT_STATUS_ANNEX_VERSION,
    kind: 'management',
    rows: MANAGEMENT_STATUS_ANNEX_ITEMS.map((item) => ({ id: item.id, label: item.label, status: null, note: '' })),
  };
}

/** 一列的狀態文字。未填回「未填」。不認得的項目用共用的狀態用字。 */
export function managementStatusLabel(rowId: string, status: StatusAnnexStatus | null): string {
  if (status === null) return STATUS_ANNEX_UNFILLED_LABEL;
  const item = ITEM_BY_ID.get(rowId);
  return item?.statusLabels[status] ?? STATUS_ANNEX_STATUS_LABELS[status];
}

/** 選這個項目的正常狀態時，公告要求寫出內容（項目欄位 `contentRequiredWhenNormal`）。 */
export function requiresContentWhenNormal(rowId: string): boolean {
  return !!ITEM_BY_ID.get(rowId)?.contentRequiredWhenNormal;
}

/**
 * 完整性檢查，回傳全部問題。沒有內容視為全部未填。送簽前的必填檢核用它。
 * @param binding 合約的範本綁定。範本 v5 起，選「已記載」的項目必須寫內容，備註上限依 `managementStatusAnnexNoteMax`。沒帶照 v4 以下。
 */
export function managementStatusAnnexIssues(annex: StatusAnnex | undefined, binding?: TemplateBinding): string[] {
  const rows = (annex ?? defaultManagementStatusAnnex()).rows;
  const closed = !!binding && closesManagementBlanks(binding);
  const noteMax = managementStatusAnnexNoteMax(binding);
  const issues: string[] = [];
  const known = new Set(rows.map((r) => r.id));
  const missingItems = MANAGEMENT_STATUS_ANNEX_ITEMS.filter((item) => !known.has(item.id));
  if (missingItems.length > 0) issues.push(`現況確認書缺少 ${missingItems.length} 個項目`);
  const unfilled = rows.filter((r) => r.status === null).length;
  if (unfilled > 0) issues.push(`現況確認書尚有 ${unfilled} 項未填狀態`);
  for (const row of rows) {
    const item = ITEM_BY_ID.get(row.id);
    if (row.status === 'defect' && item && !item.statusLabels.defect) {
      issues.push(`現況確認書「${row.label}」不得選有瑕疵`);
    } else if (row.status === 'defect' && row.note.trim() === '') {
      issues.push(`現況確認書「${row.label}」選了「${managementStatusLabel(row.id, 'defect')}」，請填備註說明`);
    }
    if (closed && row.status === 'normal' && requiresContentWhenNormal(row.id) && row.note.trim() === '') {
      issues.push(`現況確認書「${row.label}」選了「${managementStatusLabel(row.id, 'normal')}」，請填寫內容`);
    }
    if (row.note.length > noteMax) {
      issues.push(`現況確認書「${row.label}」的備註不得超過 ${noteMax} 字`);
    }
  }
  return issues;
}
