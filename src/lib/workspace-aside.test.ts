import { describe, expect, it } from 'vitest';
import type { LeaseContractFields, SignatureField } from './types';
import { fieldsStepItems, sendBlockReasons, type WizardState } from './contract-wizard';
import { canSelectStep, caseLifecycleFact, caseLifecycleSteps, checklistRows, contractDetailFacts, contractSigningAsideSteps, contractWizardChecks, contractWizardFacts, contractWizardSteps, pendingCount } from './workspace-aside';

function fields(patch: Partial<LeaseContractFields> = {}): LeaseContractFields {
  return {
    landlordName: '王大明',
    landlordEmail: 'landlord@example.com',
    tenantName: '陳小美',
    tenantEmail: 'tenant@example.com',
    propertyName: '大安區溫馨兩房',
    propertyAddress: '台北市大安區和平東路二段 100 號 3 樓',
    propertyType: '整層住家',
    propertySize: 25,
    equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' }],
    rent: 28000,
    deposit: 56000,
    startDate: '2026-09-01',
    endDate: '2027-08-31',
    payDay: 5,
    extra: '',
    ...patch,
  };
}

const sig = (signer: SignatureField['signer']): SignatureField => ({ id: signer, signer, page: 0, x: 0.5, y: 0.7, w: 0.3, h: 0.07 });
const state = (patch: Partial<WizardState> = {}): WizardState => ({ contractType: 'lease', fields: fields(), signatureFields: [sig('party_a'), sig('party_b')], ...patch });

describe('建約精靈的資訊區', () => {
  it('步驟：目前之前的步驟依缺漏標 done 或 error，之後的是 todo', () => {
    const steps = contractWizardSteps(2, state({ fields: fields({ tenantName: '' }) }));
    expect(steps.map((s) => s.state)).toEqual(['done', 'error', 'current', 'todo']);
    expect(steps.map(canSelectStep)).toEqual([true, true, false, false]);
  });

  it('檢核：資料齊全時全部通過', () => {
    const checks = contractWizardChecks(state());
    expect(pendingCount(checks)).toBe(0);
    expect(checks.every((c) => typeof c.target.step === 'number')).toBe(true);
  });

  it('檢核：缺簽名框時，那一條沒過並指向簽署區那一步', () => {
    const checks = contractWizardChecks(state({ signatureFields: [sig('party_a')] }));
    const failed = checks.filter((c) => !c.ok);
    expect(failed).toHaveLength(1);
    expect(failed[0].target.step).toBe(2);
    expect(failed[0].detail).toContain('簽名框');
  });

  it('檢核與送簽擋下用同一組函式：送簽有擋下原因時，資訊區一定有沒過的檢核（K36）', () => {
    for (const s of [state(), state({ fields: fields({ rent: null }) }), state({ signatureFields: [] })]) {
      expect(pendingCount(contractWizardChecks(s)) > 0).toBe(sendBlockReasons(s).length > 0);
    }
  });

  it('檢核：畫面狀態的額外原因掛在最後一步', () => {
    const checks = contractWizardChecks(state(), ['請先完成審查']);
    expect(checks.at(-1)).toMatchObject({ ok: false, detail: '請先完成審查', target: { step: 3 } });
  });

  it('摘要：列出文件名、簽署方式與有填的欄位，沒填的不列', () => {
    const facts = contractWizardFacts(state({ fields: fields({ rent: null }) }), 'paper');
    expect(facts.map((f) => f.label)).toEqual(['合約', '簽署方式', '物件', '出租人', '承租人', '期間']);
    expect(facts[1].value).toBe('紙本簽署');
  });

  it('紙本：簽署區那一步改成列印與簽章說明，沒有簽名框也通過（#785）', () => {
    const paper = state({ signatureFields: [], signingMethod: 'paper' });
    expect(contractWizardSteps(3, paper)[2].title).toBe('列印與簽章說明');
    const checks = contractWizardChecks(paper);
    expect(checks.find((c) => c.key === 'signature')).toMatchObject({ ok: true, label: '列印與簽章說明' });
    expect(pendingCount(checks)).toBe(0);
    expect(sendBlockReasons(paper)).toEqual([]);
    // 線上時同一份草稿要求簽名框
    expect(pendingCount(contractWizardChecks({ ...paper, signingMethod: 'online' }))).toBe(1);
  });

  it('合約詳情（#786、#877）：一位簽署人一列，寫出輪到誰；狀態放在屬性第一列', () => {
    const steps = contractSigningAsideSteps(
      [
        { fullLabel: '承租人', name: '陳小美', state: 'signed' },
        { fullLabel: '出租人', name: null, state: 'current' },
        { fullLabel: '租賃住宅管理人員', name: '林經理', state: 'waiting' },
      ],
    );
    expect(steps.map((s) => [s.title, s.state, s.note])).toEqual([
      ['承租人：陳小美', 'done', '已簽'],
      ['出租人', 'current', '輪到這位簽'],
      ['租賃住宅管理人員：林經理', 'todo', '前一位簽完後'],
    ]);
    expect(checklistRows(steps, [])).toMatchObject({ pending: 0, firstIncomplete: 1 });
    expect(checklistRows(steps, []).rows.map((r) => r.complete)).toEqual([true, false, false]);
    expect(steps.some(canSelectStep) && steps.filter(canSelectStep).length).toBe(1);
    expect(contractDetailFacts(state(), 'online', '待出租人簽')[0]).toEqual({ label: '狀態', value: '待出租人簽' });
  });

  it('案件（#787）：階段進度依狀態標示，結案全部完成，放棄停在當時的階段', () => {
    const states = (steps: ReturnType<typeof caseLifecycleSteps>) => steps.map((s) => s.state);
    expect(states(caseLifecycleSteps('lease', 'active'))).toEqual(['done', 'done', 'current', 'todo', 'todo', 'todo']);
    expect(states(caseLifecycleSteps('lease', 'closed'))).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(states(caseLifecycleSteps('lease', 'aborted'))).toEqual(['error', 'todo', 'todo', 'todo', 'todo', 'todo']);
    expect(states(caseLifecycleSteps('management', 'terminated'))).toEqual(['done', 'done', 'done', 'done']);
    expect(caseLifecycleSteps('management', 'active')[2]).toMatchObject({ title: '委託中', state: 'current' });
  });

  it('案件階段寫成屬性的一列（#877）：第幾步與共幾步', () => {
    const value = (kind: 'lease' | 'management', state: Parameters<typeof caseLifecycleSteps>[1]) => caseLifecycleFact(caseLifecycleSteps(kind, state)).value;
    expect(value('lease', 'active')).toBe('履約（第 3／6 步）');
    expect(value('lease', 'closed')).toBe('結案（第 6／6 步）');
    expect(value('management', 'terminated')).toBe('委託結束（第 4／4 步）');
  });

  it('清單的列（#877）：目前這一項的檢核全過才算完成，沒過的寫出第一個原因', () => {
    const steps = [
      { key: 'a', title: '欄位', state: 'current' as const },
      { key: 'b', title: '確認', state: 'todo' as const },
    ];
    const check = (ok: boolean) => [{ key: 'x', label: '月租金', ok, target: { step: 0 } }];
    expect(checklistRows(steps, check(true)).rows[0]).toMatchObject({ complete: true, note: '已完成' });
    expect(checklistRows(steps, check(false)).rows[0]).toMatchObject({ complete: false, note: '還差 1 項：月租金' });
    expect(checklistRows(steps, check(true)).firstIncomplete).toBe(1);
  });
});

// #803：資訊區的步驟卡片，欄位步驟逐欄列出必填欄位
describe('欄位步驟的逐項檢核（#803）', () => {
  it('每個必填欄位一項，填了就過；必填集合和「下一步」的缺漏檢查一致', () => {
    const items = fieldsStepItems(1, state({ fields: fields({ tenantName: '', rent: null as unknown as number }) }))!;
    expect(items.map((i) => i.label)).toEqual(['出租人姓名', '出租人 Email', '承租人姓名', '承租人 Email', '月租金', '租期起日', '租期迄日']);
    expect(items.filter((i) => !i.ok).map((i) => i.label)).toEqual(['承租人姓名', '月租金']);
  });

  it('只在填值後才出現的缺漏（迄日早於起日）接在必填欄位後面', () => {
    const items = fieldsStepItems(1, state({ fields: fields({ startDate: '2027-09-01', endDate: '2027-08-31' }) }))!;
    expect(items.at(-1)).toEqual({ label: '租期迄日（不得早於起日）', ok: false });
  });

  it('不是欄位步驟時是 null', () => {
    expect(fieldsStepItems(0, state())).toBeNull();
    expect(fieldsStepItems(2, state())).toBeNull();
  });

  it('資訊區的檢核：欄位步驟逐欄一條，送簽前不重複列同一個欄位缺漏', () => {
    const checks = contractWizardChecks(state({ fields: fields({ tenantName: '' }) }));
    const fieldChecks = checks.filter((c) => c.target.step === 1);
    expect(fieldChecks).toHaveLength(7);
    expect(fieldChecks.filter((c) => !c.ok).map((c) => c.label)).toEqual(['承租人姓名']);
    expect(checks.filter((c) => c.detail?.startsWith('請先完成欄位'))).toHaveLength(0);
  });
});
