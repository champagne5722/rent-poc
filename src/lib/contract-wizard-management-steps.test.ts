import { describe, expect, it } from 'vitest';
import {
  MANAGEMENT_WIZARD_STEPS,
  MGMT_STEP_CONFIRM,
  MGMT_STEP_CONTENT,
  MGMT_STEP_PARTIES,
  MGMT_STEP_PROPERTY,
  MGMT_STEP_SIGNATURE,
  WIZARD_STEPS,
  nextStepBlockReason,
  resumeStepIndex,
  stepStatuses,
  wizardStepKey,
  wizardStepsFor,
} from './contract-wizard';
import type { MandateItem } from './mandate-schedule';
import type { ManagementContract, ManagementContractFields, SignatureField } from './types';
import { ulidOf } from './test-ids';
import { NOTICE_FIELDS } from './management-notice-fixtures';
import { contractTypeDefinition } from './contract-types';
import { defaultManagementStatusAnnex } from './status-annex';

// 委託管理精靈 5 步（#261）：範本、雙方與期間、委託內容、預覽與簽署區、確認送簽。租賃類維持 4 步。

const SLOT = 'management.managed.practitioner';
const FIELDS: ManagementContractFields = {
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang.jianguo@beichen.example.com',
  termStart: '2027-01-01',
  termEnd: '2027-12-31',
  feeMode: 'monthly_fixed',
  feeValue: 3000,
  extra: '',
};
const ITEMS: MandateItem[] = [
  { propertyId: '7', propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號', scopes: ['rent_collection'] },
];
const ASSIGNMENT = { slot: SLOT, entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const sig = (signer: SignatureField['signer'], slot: string): SignatureField => ({
  id: `${signer}-${slot}`,
  signer,
  slot,
  page: 1,
  x: 0.1,
  y: 0.1,
  w: 0.2,
  h: 0.05,
});
const ALL = [sig('party_a', 'management.managed.party_a'), sig('practitioner', SLOT), sig('party_b', 'management.managed.party_b')];
const contract = (fields: ManagementContractFields, signature_fields: SignatureField[]): ManagementContract => ({
  id: ulidOf(1),
  property_id: null,
  status: 'draft',
  signature_fields,
  declined_reason: null,
  derived_from: null,
  review_delivered_on: null,
  review_delivered_at: null,
  created_at: '2026-11-09 00:00:00',
  updated_at: null,
  contract_type: 'management',
  fields,
});
const state = (fields: ManagementContractFields, mandateItems: MandateItem[] = ITEMS) => ({
  contractType: 'management' as const,
  fields,
  signatureFields: [],
  assignments: [ASSIGNMENT],
  mandateItems,
});

describe('步驟定義', () => {
  it('委託管理 5 步，標籤至多 12 個字元；租賃類維持 4 步', () => {
    expect(MANAGEMENT_WIZARD_STEPS.map((s) => s.title)).toEqual(['範本', '雙方與期間', '委託內容', '預覽與簽署區', '確認送簽']);
    expect(MANAGEMENT_WIZARD_STEPS.every((s) => [...s.title].length <= 12)).toBe(true);
    expect(wizardStepsFor('management')).toBe(MANAGEMENT_WIZARD_STEPS);
    expect(wizardStepsFor('lease')).toBe(WIZARD_STEPS);
    expect(wizardStepsFor('sublease')).toBe(WIZARD_STEPS);
    expect([MGMT_STEP_PROPERTY, MGMT_STEP_PARTIES, MGMT_STEP_CONTENT, MGMT_STEP_SIGNATURE, MGMT_STEP_CONFIRM]).toEqual([0, 1, 2, 3, 4]);
    expect(wizardStepKey('management', 2)).toBe('content');
    expect(wizardStepKey('lease', 1)).toBe('fields');
  });
});

describe('擋下一步：雙方、期間、通知歸第 2 步，其餘歸第 3 步', () => {
  it('第 2 步只列雙方與期間的缺漏，標籤原樣', () => {
    const s = state({ ...FIELDS, termEnd: '', feeMode: null }, []);
    expect(nextStepBlockReason(MGMT_STEP_PARTIES, s)).toBe('請先完成欄位：委託期間迄日、報酬約定');
    expect(nextStepBlockReason(MGMT_STEP_CONTENT, s)).toBe('請先完成欄位：委託標的清單');
  });

  it('報酬給付週期的格式問題歸第 3 步', () => {
    const s = state({ ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, feePeriodMonths: 0 } });
    expect(nextStepBlockReason(MGMT_STEP_PARTIES, s)).toBeNull();
    expect(nextStepBlockReason(MGMT_STEP_CONTENT, s)).toBe('請先完成欄位：報酬給付週期（至少 1 個月）');
  });

  it('受託人是執業主體且還沒選簽署人時，第 2 步提示先指派', () => {
    const s = { ...state({ ...FIELDS, mandataryName: '', mandataryEmail: '' }), assignments: [] };
    expect(nextStepBlockReason(MGMT_STEP_PARTIES, s)).toBe('請先指派受託人的當事人簽署人');
  });

  it('步驟列：走過但檢核未過的步驟標 error', () => {
    expect(stepStatuses(MGMT_STEP_SIGNATURE, state({ ...FIELDS, termStart: '' }))).toEqual(['finish', 'error', 'finish', 'process', 'wait']);
  });
});

describe('resumeStepIndex 的新對應（草稿存欄位，打開時推導）', () => {
  it('什麼都沒填的新草稿從第 1 步開始', () => {
    const blank = { ...FIELDS, termStart: '', termEnd: '', feeMode: null, feeValue: null };
    expect(resumeStepIndex(contract(blank, []), { mandateItems: ITEMS })).toBe(MGMT_STEP_PROPERTY);
  });

  it('雙方與期間沒填完，落在第 2 步', () => {
    expect(resumeStepIndex(contract({ ...FIELDS, termEnd: '' }, []), { mandateItems: ITEMS })).toBe(MGMT_STEP_PARTIES);
    expect(resumeStepIndex(contract({ ...FIELDS, mandatorName: '' }, []), { mandateItems: ITEMS })).toBe(MGMT_STEP_PARTIES);
  });

  it('雙方與期間已填完、委託內容沒填完，落在第 3 步，不退回前面', () => {
    expect(resumeStepIndex(contract(FIELDS, []), { mandateItems: [] })).toBe(MGMT_STEP_CONTENT);
  });

  it('欄位都填完、簽署區沒設，落在第 4 步；都齊全落在第 5 步', () => {
    expect(resumeStepIndex(contract(FIELDS, []), { mandateItems: ITEMS })).toBe(MGMT_STEP_SIGNATURE);
    expect(resumeStepIndex(contract(FIELDS, ALL), { mandateItems: ITEMS })).toBe(MGMT_STEP_CONFIRM);
  });
});

describe('只填一部分的舊草稿不退回第 1 步', () => {
  const blank = { ...FIELDS, termStart: '', termEnd: '', feeMode: null, feeValue: null };
  const resume = (fields: ManagementContractFields) => resumeStepIndex(contract(fields, []), { mandateItems: ITEMS });

  it('只填受託人代表人', () => {
    expect(resume({ ...blank, mandatary: { representative: '林代表' } })).not.toBe(MGMT_STEP_PROPERTY);
  });

  it('只填現況確認書的一項', () => {
    const annex = defaultManagementStatusAnnex();
    annex.rows[0] = { ...annex.rows[0], status: annex.rows[0].status ?? 'none' } as never;
    expect(resume({ ...blank, statusAnnex: { ...annex, rows: annex.rows.map((r, i) => (i === 0 ? { ...r, note: '有備註' } : r)) } })).not.toBe(MGMT_STEP_PROPERTY);
  });

  it('只填其他約定', () => {
    expect(resume({ ...blank, extra: '押金依現況處理' })).not.toBe(MGMT_STEP_PROPERTY);
  });

  it('只填租賃單位的標示', () => {
    expect(resume({ ...blank, units: { '7': { hasSeizure: false } } })).not.toBe(MGMT_STEP_PROPERTY);
  });
});

describe('檢查項的步驟歸屬：每一項都歸到第 2 步或第 3 步，且與 missingFields 一致', () => {
  it('所有欄位都壞的草稿：標籤與順序同 missingFields，沒有落空', () => {
    const bad = {
      ...NOTICE_FIELDS,
      mandatorName: '',
      mandatorEmail: 'x',
      mandataryName: '',
      mandataryEmail: 'x',
      termStart: '2027-02-01',
      termEnd: '2027-01-01',
      feeMode: 'rent_percentage' as const,
      feeValue: 500,
      extra: '本契約廣告僅供參考',
      managementTerms: { ...NOTICE_FIELDS.managementTerms, reviewDays: 1, feePeriodMonths: 0, feePayDay: 40, dunningDays: 0, deliveryDays: 99999, rentDeliveryNote: '廣告僅供參考' },
    };
    const definition = contractTypeDefinition('management');
    const tagged = definition.missingFieldsByStep!(bad, { mandateItems: [] });
    expect(tagged.map((i) => i.label)).toEqual(definition.missingFields(bad, { mandateItems: [] }));
    expect(tagged.length).toBeGreaterThan(8);
    expect(tagged.every((i) => i.step === 'parties' || i.step === 'content')).toBe(true);
    expect(tagged.find((i) => i.label.startsWith('其他約定事項'))?.step).toBe('parties');
    expect(tagged.find((i) => i.label === '委託標的清單')?.step).toBe('content');
    expect(tagged.find((i) => i.label.startsWith('報酬給付週期'))?.step).toBe('content');
    expect(tagged.find((i) => i.label === '報酬約定' || i.label.startsWith('報酬金額'))?.step).toBe('parties');
  });
});
