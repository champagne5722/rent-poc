// 草稿頁「雙方約定事項」區塊的欄位（#1335）：住宅租賃契約範本 v7 起，公告要租賃雙方選擇的項目。
// 欄位名稱就是送簽前缺漏的文字（terms.ts），缺項的連結靠它對回欄位。沒有預設值，沒選時下拉選單停在「請選擇」。
// 欄位的畫法沿用草稿頁既有的下拉選單與複選框（contract-draft/spec.ts 的 FieldKind），不另做元件。

import type { FieldKind, FieldSpec, SectionSpec } from '../contract-draft/spec';
import { LEASE_ENFORCEMENT_ITEMS, LEASE_NOTICE_WAYS, type LeaseNoticeTerms } from '../types';
import {
  EARLY_TERMINATION_OPTIONS,
  ELECTRONIC_NOTICE_OPTIONS,
  ENFORCEMENT_ITEM_LABELS,
  ENFORCEMENT_OPTIONS,
  LEASE_NOTICE_TERM_LABELS as L,
  NOTARIZATION_OPTIONS,
  NOTICE_WAY_LABELS,
  RESTORE_ON_RETURN_OPTIONS,
} from './terms';

type Fields = Record<string, unknown>;
type MakeField = (path: string[], label: string, kind: FieldKind, extra?: Partial<FieldSpec>) => FieldSpec;

/** 區塊的標題。 */
export const LEASE_NOTICE_SECTION_TITLE = '雙方約定事項';

const termsOf = (fields: Fields): LeaseNoticeTerms => (fields.leaseTerms as LeaseNoticeTerms | undefined) ?? {};

export function leaseNoticeSection(_fields: Fields, field: MakeField): SectionSpec {
  const p = (key: keyof LeaseNoticeTerms) => ['leaseTerms', key];
  const pick = (key: keyof LeaseNoticeTerms, options: readonly { value: string; label: string }[], hint: string, extra: Partial<FieldSpec> = {}) =>
    field(p(key), L[key], 'select', { options, hint, match: [L[key]], ...extra });
  return {
    id: 'lease-notice',
    title: LEASE_NOTICE_SECTION_TITLE,
    fields: [
      pick('restoreOnReturn', RESTORE_ON_RETURN_OPTIONS, '契約第十條：承租人經出租人同意室內裝修，返還租賃住宅時怎麼處理。'),
      field(p('restoreOtherNote'), L.restoreOtherNote, 'text', { match: [L.restoreOtherNote], visible: (f) => termsOf(f).restoreOnReturn === 'other' }),
      pick('earlyTermination', EARLY_TERMINATION_OPTIONS, '契約第十四條：除了法定的提前終止事由，租期屆滿前雙方得不得任意終止。得終止時要提前一個月通知，違約金最高一個月租金。'),
      pick('electronicNotice', ELECTRONIC_NOTICE_OPTIONS, '契約第二十條：通知以郵寄到契約記載的地址為準，雙方得另外約定電子方式。'),
      field(p('electronicNoticeWays'), L.electronicNoticeWays, 'checks', {
        options: LEASE_NOTICE_WAYS.map((way) => ({ value: way, label: NOTICE_WAY_LABELS[way] })),
        hint: '電子郵件信箱用雙方在這份合約的 Email。',
        match: [L.electronicNoticeWays],
        visible: (f) => termsOf(f).electronicNotice === 'agreed',
      }),
      pick('notarization', NOTARIZATION_OPTIONS, '契約第二十一條。'),
      pick('enforcement', ENFORCEMENT_OPTIONS, '辦理公證時，公證書是否載明下列事項應逕受強制執行。', { visible: (f) => termsOf(f).notarization === 'agreed' }),
      field(p('enforcementItems'), L.enforcementItems, 'checks', {
        options: LEASE_ENFORCEMENT_ITEMS.map((item) => ({ value: item, label: ENFORCEMENT_ITEM_LABELS[item] })),
        match: [L.enforcementItems],
        visible: (f) => termsOf(f).notarization === 'agreed' && termsOf(f).enforcement === 'agreed',
      }),
    ],
  };
}
