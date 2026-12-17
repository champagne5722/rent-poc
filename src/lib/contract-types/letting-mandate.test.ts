import { describe, expect, it } from 'vitest';
import { wizardStepsFor, resumeStepIndex, nextStepBlockReason } from '../contract-wizard';
import { LETTING } from '../letting-mandate/fixtures';
import type { Contract, LettingMandateContractFields } from '../types';
import { contractTypeDefinition } from './index';

// 委託租賃契約接上共用的建約流程（#855）：步驟、每一步的缺漏與續作的位置。

const definition = contractTypeDefinition('letting_mandate');
const blank = definition.initialFields({ property: null } as never) as LettingMandateContractFields;
const filled = { ...blank, ...LETTING } as LettingMandateContractFields;

describe('委託租賃契約的建約步驟', () => {
  it('欄位分成「雙方與期間」「委託內容」兩步', () => {
    expect(wizardStepsFor('letting_mandate').map((step) => step.key)).toEqual(['property', 'parties', 'content', 'signature', 'confirm']);
  });

  it('沒填的欄位列名稱，分在畫面上有那個欄位的步驟', () => {
    const missing = definition.missingFieldsByStep!(blank);
    const of = (step: string) => missing.filter((m) => m.step === step).map((m) => m.label);
    expect(of('parties')).toEqual(expect.arrayContaining(['委託人電話', '受託人統一編號', '經紀人姓名', '委託期間起日', '服務報酬（幾個月租金）']));
    expect(of('content')).toEqual(expect.arrayContaining(['房屋地址', '租金', '委託人是否為轉租', '爭議處理']));
    expect([...of('parties'), ...of('content')].sort()).toEqual([...definition.missingFields(blank)].sort());
  });

  it('全部填完：沒有缺漏，續作落在簽署區', () => {
    expect(definition.missingFieldsForSend(filled)).toEqual([]);
    expect(resumeStepIndex({ contract_type: 'letting_mandate', fields: filled, signature_fields: [] } as unknown as Contract)).toBe(3);
  });

  it('委託內容沒填完不能往下一步', () => {
    expect(nextStepBlockReason(2, { contractType: 'letting_mandate', fields: { ...filled, purpose: '' }, signatureFields: [] } as never)).toContain('出租用途');
  });
});
