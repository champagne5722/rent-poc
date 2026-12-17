import { describe, expect, it } from 'vitest';
import type { SpineStep } from '../../case-model';
import { CASES } from './cases';
import { DEMO_CASE_ACCOUNTS, demoCaseRows, resolveDemoCaseAccount } from './case-list-rows';
import { SPEC_BASE_DATE, type SpecDate } from './dates';

// 新版案件列表的列（#872）。看得到的案件照示範資料規格 4.5；步驟、前提與進度由 case-model 推導。

const ids = (email: string) => demoCaseRows(email as never, SPEC_BASE_DATE).map((r) => r.id).sort();
const SPINE_NUMBER: Record<SpineStep, number> = { create: 1, parties: 2, documents: 3, signing: 4, ongoing: 5, ended: 6 };

describe('案件列表的列（示範資料規格 4.5）', () => {
  it('六個帳號看到的案件和規格列的相同', () => {
    expect(ids('a.admin@example.com')).toEqual(['L-05c', 'L-05e', 'L-06a', 'M-02', 'M-03', 'M-04', 'M-05a', 'M-05c', 'M-06a']);
    expect(ids('b.admin@example.com')).toEqual(['P-01', 'P-02', 'P-03', 'P-04', 'P-05', 'P-06', 'S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06a', 'S-06b']);
    expect(ids('d.admin@example.com')).toEqual(['L-03', 'L-04', 'L-05b', 'L-06d', 'M-05b', 'R-04', 'R-05b', 'R-06b']);
    expect(ids('c.admin@example.com')).toEqual(['R-01', 'R-02', 'R-03', 'R-05a', 'R-05c', 'R-06']);
    expect(ids('chen.ming@example.com')).toEqual(['L-02', 'L-03', 'L-04', 'L-05b', 'L-05c', 'L-06d', 'M-05b', 'M-05c', 'R-05b', 'R-05c', 'R-06b']);
    expect(ids('lin@example.com')).toEqual(['L-01', 'L-05a', 'L-06a', 'L-90', 'M-06a', 'R-04']);
  });

  it('看不到不該看到的案件：居間的經紀業者看不到租賃案件本身', () => {
    expect(ids('c.admin@example.com')).not.toContain('L-05c');
    expect(ids('c.admin@example.com')).not.toContain('L-05d');
  });

  it('已結束的案件標成已結束，由預設檢視過濾（林小姐的已放棄案件）', () => {
    const l90 = demoCaseRows('lin@example.com', SPEC_BASE_DATE).find((r) => r.id === 'L-90')!;
    expect(l90.statusClass).toBe('ended');
  });

  it('案件名稱用法定的五種業務名稱', () => {
    const names = new Set(DEMO_CASE_ACCOUNTS.flatMap((a) => demoCaseRows(a.email, SPEC_BASE_DATE).map((r) => r.keywords.split(' ')[0])));
    expect([...names].sort()).toEqual(['委託租賃案件', '委託管理案件', '包租案件', '租賃案件', '轉租案件'].sort());
  });

  it('步驟由 case-model 推導，等於資料檔寫的步驟', () => {
    for (const a of DEMO_CASE_ACCOUNTS) {
      for (const r of demoCaseRows(a.email, SPEC_BASE_DATE)) expect(SPINE_NUMBER[r.step], r.id).toBe(CASES.find((c) => c.code === r.id)!.step);
    }
  });

  it('進度：已生效的案件 n 等於 m；簽署中的案件還沒完成；已放棄的案件沒有要算的項目', () => {
    const rows = DEMO_CASE_ACCOUNTS.flatMap((a) => demoCaseRows(a.email, SPEC_BASE_DATE));
    for (const r of rows) {
      if (r.state === 'aborted') {
        expect(r.progress, r.id).toEqual({ done: 0, total: 0 });
        continue;
      }
      expect(r.progress.total, r.id).toBeGreaterThan(0);
      if (r.state === 'active') expect(r.progress.done, r.id).toBe(r.progress.total);
      if (r.state === 'signing' || r.state === 'draft') expect(r.progress.done, r.id).toBeLessThan(r.progress.total);
    }
  });

  it('列的文字不出現示範資料的內部代號', () => {
    for (const a of DEMO_CASE_ACCOUNTS) {
      for (const r of demoCaseRows(a.email, SPEC_BASE_DATE)) {
        const { id: _id, ...shown } = r;
        expect(JSON.stringify(shown), r.id).not.toMatch(/\b(?:[LMPSR]-\d{2}[a-z]?|RE-\d{2}|OW-[A-Z]+)\b/);
      }
    }
  });

  it('日期平移到今天，步驟與進度不變', () => {
    const later = '2027-03-01' as SpecDate;
    const base = demoCaseRows('d.admin@example.com', SPEC_BASE_DATE);
    const moved = demoCaseRows('d.admin@example.com', later);
    expect(moved.map((r) => [r.step, r.progress])).toEqual(base.map((r) => [r.step, r.progress]));
    expect(moved.find((r) => r.termEnd !== null)!.termEnd).not.toBe(base.find((r) => r.termEnd !== null)!.termEnd);
  });

  it('不認得的帳號用第一個', () => {
    expect(resolveDemoCaseAccount('nobody')).toBe('a.admin@example.com');
    expect(resolveDemoCaseAccount('lin@example.com')).toBe('lin@example.com');
  });
});
