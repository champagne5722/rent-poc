import { describe, expect, it } from 'vitest';
import { mandateEndFact, mandateEndView } from './mandate-end';

// 新版案件詳情的委託到期與終止（#1044，規格 #1028 R13）：什麼案件、什麼狀態顯示什麼。

const base = { kind: 'letting_mandate', state: 'active', termEnd: '2027-01-31', canTerminate: true, today: '2027-01-20' } as const;

describe('mandateEndView', () => {
  it('只給委託管理與委託租賃', () => {
    for (const kind of ['lease', 'master_lease', 'sublease'] as const) expect(mandateEndView({ ...base, kind })).toBeNull();
  });
  it('草稿與簽署中沒有這一區', () => {
    for (const state of ['draft', 'signing', 'aborted'] as const) expect(mandateEndView({ ...base, state })).toBeNull();
  });
  it('生效中：有終止入口，名稱依案件種類', () => {
    expect(mandateEndView(base)).toMatchObject({ phase: 'active', canTerminate: true, caseName: '委託租賃', delists: true });
    expect(mandateEndView({ ...base, kind: 'management' })).toMatchObject({ caseName: '委託管理', delists: false });
  });
  it('生效中但沒有權限：不給終止入口', () => {
    expect(mandateEndView({ ...base, canTerminate: false })).toMatchObject({ phase: 'active', canTerminate: false });
  });
  it('已到期與已終止：沒有終止入口，即使有權限', () => {
    expect(mandateEndView({ ...base, state: 'expired' })).toMatchObject({ phase: 'expired', canTerminate: false });
    expect(mandateEndView({ ...base, state: 'terminated' })).toMatchObject({ phase: 'terminated', canTerminate: false });
  });
});

describe('mandateEndFact（屬性欄的到期日）', () => {
  it('生效中：寫出剩幾天', () => {
    expect(mandateEndFact({ state: 'active', termEnd: '2027-01-31', today: '2027-01-20' })).toEqual({ label: '到期日', value: '2027-01-31（還有 11 天）' });
  });
  it('最後一天：寫今天是最後一天', () => {
    expect(mandateEndFact({ state: 'active', termEnd: '2027-01-31', today: '2027-01-31' })?.value).toBe('2027-01-31（今天是委託的最後一天）');
  });
  it('過了最後一天但計時器還沒轉換：寫明等系統轉成已到期', () => {
    expect(mandateEndFact({ state: 'active', termEnd: '2027-01-31', today: '2027-02-01' })?.value).toBe('2027-01-31（已過最後一天，系統會轉成已到期）');
  });
  it('已到期：寫已到期', () => {
    expect(mandateEndFact({ state: 'expired', termEnd: '2027-01-31', today: '2027-02-05' })?.value).toBe('2027-01-31（已到期）');
  });
  it('已終止：不寫到期日（立刻生效，沒有終止日）', () => {
    expect(mandateEndFact({ state: 'terminated', termEnd: '2027-01-31', today: '2027-01-10' })).toBeNull();
  });
  it('沒有委託期間：不寫', () => {
    expect(mandateEndFact({ state: 'active', termEnd: null, today: '2027-01-10' })).toBeNull();
  });
});
