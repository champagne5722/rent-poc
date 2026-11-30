import { describe, expect, it } from 'vitest';
import {
  masterLeaseExpired,
  masterLeaseInForce,
  masterLeaseProblem,
  masterLeaseTermEnded,
  NO_VALID_MASTER_LEASE_MESSAGE,
  normalizeDate,
  SUBLEASE_EXCEEDS_MASTER_PERIOD_MESSAGE,
  type MasterLeaseValidityFacts,
} from './rules';

// 轉租合約對包租案件的有效性規則（MIL-211 資料段二甲）。純函式：今天的日期由呼叫端傳入。

const MASTER: MasterLeaseValidityFacts = { state: 'active', contractCompleted: true, leaseStart: '2027-01-01', leaseEnd: '2029-12-31' };
const INSIDE = { startDate: '2027-02-01', endDate: '2028-01-31' };

describe('到期的邊界：台北日期小於或等於 lease_end 仍有效，隔天起無效', () => {
  it('到期當天仍有效，隔天起無效', () => {
    expect(masterLeaseExpired('2029-12-31', '2029-12-31')).toBe(false);
    expect(masterLeaseExpired('2029-12-31', '2030-01-01')).toBe(true);
    expect(masterLeaseExpired('2029-12-31', '2027-01-01')).toBe(false);
  });

  it('lease_end 沒有填或格式不合：視為已到期（fail closed）', () => {
    for (const bad of [null, '', '2029-12-3', '2029/12/31', '2029-02-30', '2029-13-01']) {
      expect(masterLeaseExpired(bad, '2027-01-01'), String(bad)).toBe(true);
    }
  });

  it('normalizeDate 只收真實存在的 YYYY-MM-DD', () => {
    expect(normalizeDate('2028-02-29')).toBe('2028-02-29');
    expect(normalizeDate('2029-02-29')).toBeNull();
    expect(normalizeDate(undefined)).toBeNull();
  });
});

// MIL-257：屋主記錄包租案件結束的條件。方向與 masterLeaseExpired 相反
describe('masterLeaseTermEnded：租期最後一天過了才算，當天還沒過', () => {
  it('最後一天當天未過，隔天起已過', () => {
    expect(masterLeaseTermEnded('2029-12-31', '2029-12-31')).toBe(false);
    expect(masterLeaseTermEnded('2029-12-31', '2030-01-01')).toBe(true);
    expect(masterLeaseTermEnded('2029-12-31', '2027-01-01')).toBe(false);
  });

  it('沒填或格式不合：未過（擋下）。與 masterLeaseExpired 的方向相反', () => {
    for (const bad of [null, '', '2029-12-3', '2029/12/31', '2029-02-30', '2029-13-01']) {
      expect(masterLeaseTermEnded(bad, '2099-01-01'), String(bad)).toBe(false);
      expect(masterLeaseExpired(bad, '2027-01-01'), String(bad)).toBe(true);
    }
  });
});

describe('masterLeaseProblem', () => {
  it('包租有效、轉租在包租期間內：沒有問題，包含包租的第一天與最後一天', () => {
    expect(masterLeaseProblem(MASTER, INSIDE, '2027-06-01')).toBeNull();
    expect(masterLeaseProblem(MASTER, { startDate: '2027-01-01', endDate: '2029-12-31' }, '2027-06-01')).toBeNull();
  });

  it('包租案件不是 active：no_valid_master_lease', () => {
    for (const state of ['draft', 'signing', 'move_out', 'settling', 'closed', 'aborted']) {
      expect(masterLeaseProblem({ ...MASTER, state }, INSIDE, '2027-06-01'), state).toEqual({
        code: 'no_valid_master_lease',
        message: NO_VALID_MASTER_LEASE_MESSAGE,
      });
    }
  });

  it('包租合約沒有簽完、沒有包租案件、沒有租期：no_valid_master_lease', () => {
    expect(masterLeaseProblem({ ...MASTER, contractCompleted: false }, INSIDE, '2027-06-01')?.code).toBe('no_valid_master_lease');
    expect(masterLeaseProblem(null, INSIDE, '2027-06-01')?.code).toBe('no_valid_master_lease');
    expect(masterLeaseProblem({ ...MASTER, leaseStart: null }, INSIDE, '2027-06-01')?.code).toBe('no_valid_master_lease');
    expect(masterLeaseProblem({ ...MASTER, leaseEnd: null }, INSIDE, '2027-06-01')?.code).toBe('no_valid_master_lease');
  });

  it('包租租期已屆滿：no_valid_master_lease，當天還有效', () => {
    expect(masterLeaseProblem(MASTER, INSIDE, '2029-12-31')).toBeNull();
    expect(masterLeaseProblem(MASTER, INSIDE, '2030-01-01')?.code).toBe('no_valid_master_lease');
  });

  it('轉租起日早於包租起日，或迄日晚於包租迄日：sublease_exceeds_master_period', () => {
    const expected = { code: 'sublease_exceeds_master_period', message: SUBLEASE_EXCEEDS_MASTER_PERIOD_MESSAGE };
    expect(masterLeaseProblem(MASTER, { startDate: '2026-12-31', endDate: '2028-01-31' }, '2027-06-01')).toEqual(expected);
    expect(masterLeaseProblem(MASTER, { startDate: '2027-02-01', endDate: '2030-01-01' }, '2027-06-01')).toEqual(expected);
  });

  it('包租無效時只回 no_valid_master_lease，不再比對期間', () => {
    expect(masterLeaseProblem({ ...MASTER, state: 'closed' }, { startDate: '2000-01-01', endDate: '2099-01-01' }, '2027-06-01')?.code).toBe(
      'no_valid_master_lease',
    );
  });

  it('轉租租期還沒填：不比對期間', () => {
    expect(masterLeaseProblem(MASTER, { startDate: null, endDate: null }, '2027-06-01')).toBeNull();
  });

  it('masterLeaseInForce 與 masterLeaseProblem 對有效的判定一致', () => {
    expect(masterLeaseInForce(MASTER, '2027-06-01')).toBe(true);
    expect(masterLeaseInForce({ ...MASTER, contractCompleted: false }, '2027-06-01')).toBe(false);
    expect(masterLeaseInForce(null, '2027-06-01')).toBe(false);
  });
});
