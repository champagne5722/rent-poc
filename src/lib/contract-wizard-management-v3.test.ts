import { describe, expect, it } from 'vitest';
import { mandateItemsForFields } from '@/components/contract-wizard/management/management-form';
import { MANDATOR_CONTACT_REQUIRED_NOTICE, mandatorContactRequiredNotice } from './labels/management-wizard-labels';
import { NOTICE_FIELDS, NOTICE_ITEMS } from './management-notice-fixtures';
import { MGMT_STEP_CONTENT, MGMT_STEP_PARTIES, nextStepBlockReason, sendBlockReasons } from './contract-wizard';
import type { ManagementContractFields, SignatureField } from './types';

// 建約 wizard 確認頁的缺漏清單改用送簽的必填檢核（MIL-212 畫面段甲，決定 8）。
// 範本 v3 的必填欄位有二十多項，等伺服器回 400 才看到太晚。

const SLOT = 'management.managed.practitioner';
const ASSIGNMENT = { slot: SLOT, entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const box = (signer: SignatureField['signer'], slot: string): SignatureField => ({ id: `${signer}-${slot}`, signer, slot, page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
const SIGNATURE_FIELDS = [box('party_a', 'management.managed.party_a'), box('practitioner', SLOT), box('party_b', 'management.managed.party_b')];

const DRAFT: ManagementContractFields = {
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang@beichen.example.com',
  termStart: '2027-01-01',
  termEnd: '2027-12-31',
  feeMode: 'rent_percentage',
  feeValue: 8,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 3,
  clauses: [],
};

const state = (fields: ManagementContractFields) => ({
  contractType: 'management' as const,
  fields,
  signatureFields: SIGNATURE_FIELDS,
  assignments: [ASSIGNMENT],
  mandateItems: mandateItemsForFields(fields, NOTICE_ITEMS),
});

describe('確認頁的送簽缺漏清單（範本 v3）', () => {
  it('全部欄位填完：沒有擋下原因', () => {
    expect(sendBlockReasons(state(NOTICE_FIELDS))).toEqual([]);
  });

  it('v3 的必填欄位沒填：一次列出，用送簽前檢核的欄位名稱', () => {
    const [reason] = sendBlockReasons(state(DRAFT));
    expect(reason).toMatch(/^請先完成欄位：/);
    for (const label of ['受託人代表人姓名', '受託人營業地址', '報酬給付週期', '報酬給付方式', '催收租金的期限日數']) {
      expect(reason).toContain(label);
    }
    expect(reason).toContain('信義小宅有無設定他項權利');
    expect(reason).toContain('信義小宅有無查封登記');
    expect(reason).toMatch(/現況確認書尚有 12 項未填狀態/);
  });

  it('委託人填的三項分成另一句，提示請委託人到平台填寫，不列在業者要補的欄位裡', () => {
    const reasons = sendBlockReasons(state({ ...DRAFT }));
    const mandator = reasons.find((r) => r.startsWith(MANDATOR_CONTACT_REQUIRED_NOTICE));
    expect(mandator).toBe(`${MANDATOR_CONTACT_REQUIRED_NOTICE}：委託人戶籍地址、委託人通訊地址、委託人聯絡電話`);
    expect(reasons[0]).not.toContain('委託人戶籍地址');
  });

  it('只缺委託人的三項：只有請委託人填寫這一句', () => {
    const reasons = sendBlockReasons(state({ ...NOTICE_FIELDS, mandatorContact: undefined }));
    expect(reasons).toEqual([`${MANDATOR_CONTACT_REQUIRED_NOTICE}：委託人戶籍地址、委託人通訊地址、委託人聯絡電話`]);
  });

  it('委託範圍與勾選的項目不一致時列出原因，由勾選推導後一致', () => {
    const stale = NOTICE_ITEMS.map((item) => ({ ...item, scopes: ['repair' as const] }));
    const fields: ManagementContractFields = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, optionalItems: ['rent_collection'] } };
    const staleReasons = sendBlockReasons({ ...state(fields), mandateItems: stale });
    expect(staleReasons.join('')).toContain('委託範圍與委託管理項目不一致');
    expect(sendBlockReasons(state(fields)).join('')).not.toContain('委託範圍與委託管理項目不一致');
  });

  it('雙方與期間、委託內容按下一步不被送簽才要的欄位擋住，只擋格式與基本欄位', () => {
    expect(nextStepBlockReason(MGMT_STEP_PARTIES, { ...state(DRAFT), signatureFields: [] })).toBeNull();
    expect(nextStepBlockReason(MGMT_STEP_CONTENT, { ...state(DRAFT), signatureFields: [] })).toBeNull();
  });
});

describe('委託人是代辦帳號時的提示（MIL-265）', () => {
  it('保留網域的 email 用補填的提示，其他 email 與沒有 email 維持原樣', () => {
    expect(mandatorContactRequiredNotice('owner-01abc@proxy.invalid')).toBe('委託人是代辦帳號，請屋主補填');
    expect(mandatorContactRequiredNotice('wang@example.com')).toBe(MANDATOR_CONTACT_REQUIRED_NOTICE);
    expect(mandatorContactRequiredNotice(undefined)).toBe(MANDATOR_CONTACT_REQUIRED_NOTICE);
  });
});
