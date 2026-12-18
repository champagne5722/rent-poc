import { describe, expect, it } from 'vitest';
import type { MasterLeaseValidityFacts, SubleaseMasterLeaseFacts } from '../master-lease-validity/rules';
import type { RoutingFacts } from '../signature-routing';
import { checkSendPreconditions, type SendPreconditionFacts } from './check';

// 送簽前提的包租檢查（MIL-211 資料段二甲）。純函式：事實由 loadMasterLeaseSendFacts 載入，今天的日期取自 `at` 的台北日期。

const SUBLEASE: RoutingFacts = { documentType: 'lease', caseKind: 'sublease', brokerMediated: false };
const LEASE: RoutingFacts = { documentType: 'lease', caseKind: 'lease', businessType: 'self_managed', brokerMediated: false };
const MASTER: MasterLeaseValidityFacts = { state: 'active', leaseStart: '2027-01-01', leaseEnd: '2029-12-31' };
const INSIDE = { startDate: '2027-02-01', endDate: '2028-01-31' };

function facts(masterLease: SubleaseMasterLeaseFacts | undefined, at = '2027-06-01T12:00:00+08:00', routing: RoutingFacts = SUBLEASE): SendPreconditionFacts {
  return { routing, at, entities: {}, registryAvailable: true, signers: [], ...(masterLease ? { masterLease } : {}) };
}
const codes = (f: SendPreconditionFacts) => checkSendPreconditions(f).reasons.map((r) => r.code);
const masterCodes = (f: SendPreconditionFacts) =>
  codes(f).filter((c) => c === 'no_valid_master_lease' || c === 'sublease_exceeds_master_period' || c === 'no_sublease_consent');

describe('checkSendPreconditions：轉租合約對包租案件', () => {
  it('沒有傳事實：不檢查', () => {
    expect(masterCodes(facts(undefined))).toEqual([]);
  });

  it('包租有效、轉租在期間內：沒有包租相關的原因', () => {
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: true }))).toEqual([]);
  });

  it('包租案件不是 active、找不到：no_valid_master_lease', () => {
    expect(masterCodes(facts({ master: { ...MASTER, state: 'closed' }, sublease: INSIDE, subleaseConsent: true }))).toEqual(['no_valid_master_lease']);
    expect(masterCodes(facts({ master: null, sublease: INSIDE, subleaseConsent: true }))).toEqual(['no_valid_master_lease']);
  });

  it('包租租期到期：用送簽時間的台北日期。最後一天（含）仍有效，隔天起擋下', () => {
    // 2029-12-31 的 23:59（台北）仍有效。UTC 是 15:59，仍是同一天
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: true }, '2029-12-31T23:59:00+08:00'))).toEqual([]);
    // 台北 2030-01-01 00:00 是 UTC 2029-12-31 16:00：UTC 日期還是 12-31，但台北已經是隔天
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: true }, '2029-12-31T16:00:00Z'))).toEqual(['no_valid_master_lease']);
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: true }, '2030-01-01T09:00:00+08:00'))).toEqual(['no_valid_master_lease']);
  });

  it('轉租期間超出包租期間：sublease_exceeds_master_period', () => {
    expect(masterCodes(facts({ master: MASTER, sublease: { startDate: '2026-12-31', endDate: '2028-01-31' }, subleaseConsent: true }))).toEqual(['sublease_exceeds_master_period']);
    expect(masterCodes(facts({ master: MASTER, sublease: { startDate: '2027-02-01', endDate: '2030-01-01' }, subleaseConsent: true }))).toEqual(['sublease_exceeds_master_period']);
  });

  it('包租有效，但這件包租案件沒有有效的轉租同意出租權源：no_sublease_consent（#855 丙段，ADR-0112 決議 5）', () => {
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: false }))).toEqual(['no_sublease_consent']);
  });

  it('包租無效時只回 no_valid_master_lease，不再看轉租同意', () => {
    expect(masterCodes(facts({ master: null, sublease: INSIDE, subleaseConsent: false }))).toEqual(['no_valid_master_lease']);
  });

  it('不是轉租合約：傳了事實也忽略', () => {
    expect(masterCodes(facts({ master: null, sublease: INSIDE, subleaseConsent: true }, undefined, LEASE))).toEqual([]);
  });

  it('擋下時 ok 是 false，原因一次與其他原因並列', () => {
    const result = checkSendPreconditions(facts({ master: null, sublease: INSIDE, subleaseConsent: true }));
    expect(result.ok).toBe(false);
    expect(result.reasons.map((r) => r.code)).toContain('no_valid_master_lease');
  });

  it('送簽時間格式不合：fail closed', () => {
    expect(masterCodes(facts({ master: MASTER, sublease: INSIDE, subleaseConsent: true }, 'not-a-date'))).toEqual(['no_valid_master_lease']);
  });
});
