import type { OwnerMandateRequest, OwnerUnitOptions, PropertyGroup, UnitOptionState, MandateRequestLinkView } from '@/lib/types';
import { displayCodeText, practiceSummary, requestTitle, objectButtonLabel, toRegistrationLabel, unitLineText, unitMetaText } from '@/lib/mandate-requests/owner-flow-texts';
import { BACKFILL_TITLE, NOTICE_OBJECT_LABEL, NOTICE_SECTION_TITLE, type PrincipalNoticeState } from '@/lib/mandate-requests/principal-notice';

// 屋主申請連結頁（#1538）畫面檢查用的假資料：文案檢查（src/lib/ui-copy/pages.ts）與畫面測試共用。業者名稱、統編、物件名稱與地址是假的。

export const FIXTURE_PRACTICE = '北辰租賃';
export const FIXTURE_TAX_ID = '24680135';
export const FIXTURE_ADDRESS = '台北市大安區和平東路二段 100 號';
export const FIXTURE_DRAFT_NAME = '大安區兩房';
export const FIXTURE_UNIT_NAME = '和平東路兩房';

export const linkViewFixture = (): MandateRequestLinkView => ({
  kind: 'management',
  kind_label: '委託管理申請',
  practice: { name: FIXTURE_PRACTICE, tax_id: FIXTURE_TAX_ID, verified_kinds: ['management'] },
  expires_at: '2026-12-31T00:00:00.000Z',
});

export const requestFixture = (extra: Partial<OwnerMandateRequest> = {}): OwnerMandateRequest => ({
  id: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'pending_owner',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: '2026-11-17T02:00:00.000Z',
  submitted_at: null,
  withdrawn_at: null,
  accepted_at: null,
  closed_at: null,
  closed_by: null,
  practice: { name: FIXTURE_PRACTICE, tax_id: FIXTURE_TAX_ID, verified_kinds: ['management'] },
  draft: null,
  has_transcript: false,
  confirmed_unit_id: null,
  unit_ids: [],
  consent_notice: null,
  progress: 'not_confirmed',
  principal_notice: { recorded: true, is_submitter: true },
  ...extra,
});

/** 代填資料與個資告知：告知全文是有版本的資料，原樣顯示。 */
export const DRAFT_NOTICE_TEXT = '蒐集目的：登錄你的物件。\n你可以不同意。\n不同意時，仍能確認資料。';
export const draftFixture = (): NonNullable<OwnerMandateRequest['draft']> => ({ name: FIXTURE_DRAFT_NAME, address: FIXTURE_ADDRESS, type: '整層住家', size: 24, default_rent: 28000, note: '近捷運站' }) as unknown as NonNullable<OwnerMandateRequest['draft']>;
export const consentNoticeFixture = (): NonNullable<OwnerMandateRequest['consent_notice']> => ({ notice_type: 'mandate_request_draft', version: 2, title: '物件資料告知', text: DRAFT_NOTICE_TEXT });

export const PRINCIPAL_NOTICE_TEXT = '你要把房子交給業者處理。\n蒐集目的：讓業者擬定契約時知道委託人是誰。\n你可以不同意。';
export const principalNoticeFixture = (agreed: boolean): { state: PrincipalNoticeState; answer?: 'none' } => ({
  state: { notice_type: 'request_principal_sharing', version: 1, title: '申請送出者資料告知', text: PRINCIPAL_NOTICE_TEXT, agreed },
});

const unitOf = (id: string) =>
  ({
    id: `P-${id}`,
    rental_unit_id: id,
    name: `${FIXTURE_UNIT_NAME} ${id}`,
    archived_at: null,
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: id === 'U1' ? 'A-001' : null },
  }) as unknown as PropertyGroup['units'][number];

export const optionsFixture = (states: Record<string, UnitOptionState>): OwnerUnitOptions => ({
  groups: [{ id: 'G1', address: FIXTURE_ADDRESS, units: Object.keys(states).map(unitOf) }] as unknown as PropertyGroup[],
  states,
});

/** 假資料裡屬於使用者資料（名稱、地址、固定的字與資料連在一起的句子）。 */
export const FIXTURE_USER_DATA: readonly string[] = [
  FIXTURE_PRACTICE,
  FIXTURE_TAX_ID,
  FIXTURE_ADDRESS,
  FIXTURE_DRAFT_NAME,
  '整層住家',
  '24 坪',
  '28,000 元/月',
  '近捷運站',
  'A-001',
  requestTitle(FIXTURE_PRACTICE, '委託管理申請'),
  practiceSummary(FIXTURE_TAX_ID, '租賃住宅代管業者'),
  displayCodeText('A-001'),
  unitMetaText('整戶', FIXTURE_ADDRESS),
  // 「不同意」的名稱：看得見的字加告知的標題，兩段固定的字連在一起
  objectButtonLabel(NOTICE_OBJECT_LABEL, NOTICE_SECTION_TITLE),
  objectButtonLabel(NOTICE_OBJECT_LABEL, BACKFILL_TITLE),
  ...['U1', 'U2', 'U3', 'U4'].flatMap((id) => [`${FIXTURE_UNIT_NAME} ${id}`, unitLineText(`${FIXTURE_UNIT_NAME} ${id}`, '整戶'), toRegistrationLabel(`${FIXTURE_UNIT_NAME} ${id}`)]),
];
