// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Contract } from '../types';
import { annexViewOfContract } from './from-contract';

// 資料庫的包租合約換成附件頁的資料（#862）。

const CASE = { id: 'CASE1', title: '台北市大安區和平東路二段' };
const contract = (over: { status?: string; templateVersion?: number; fields?: object; type?: string; signing_method?: 'online' | 'paper' }) =>
  ({
    id: '01CONTRACT',
    contract_type: over.type ?? 'master_lease',
    status: over.status ?? 'draft',
    signing_method: over.signing_method,
    fields: { templateVersion: over.templateVersion ?? 4, landlordName: '林屋主', landlordEmail: 'lin@example.com', tenantName: '好室包租', tenantEmail: 'b@example.com', ...over.fields },
  }) as unknown as Contract;

describe('annexViewOfContract', () => {
  it('包租契約書範本 v4 起才有附件；v3 以下與其他類型的合約沒有', () => {
    expect(annexViewOfContract(contract({ templateVersion: 3 }), CASE, '好室包租', 'condition')).toBeNull();
    expect(annexViewOfContract(contract({ type: 'lease' }), CASE, '好室包租', 'condition')).toBeNull();
    expect(annexViewOfContract(contract({}), CASE, '好室包租', 'condition')).not.toBeNull();
  });

  it('草稿可以改寫；離開草稿之後不能，且說明原因', () => {
    expect(annexViewOfContract(contract({}), CASE, '好室包租', 'repair')).toMatchObject({ editable: true, lockedReason: null, statusLabel: '草稿' });
    for (const status of ['awaiting_landlord', 'awaiting_tenant', 'awaiting_practitioner', 'completed', 'rejected', 'voided']) {
      const view = annexViewOfContract(contract({ status }), CASE, '好室包租', 'repair');
      expect(view?.editable, status).toBe(false);
      expect(view?.lockedReason, status).toContain('不能改寫');
      expect(view?.lockedReason, status).toContain('撤回或拒簽之後，複製為新草稿才能重新填寫');
    }
  });

  it('附件內容取自合約欄位，沒填的是官方的空白表單；立約日與當事人也取自合約', () => {
    const blank = annexViewOfContract(contract({}), CASE, '好室包租', 'condition')!;
    expect(blank.conditionAnnex.choices).toEqual({});
    expect(blank.repairAnnex.entries).toEqual({});
    expect(blank.contractDate).toBeNull();
    const filled = annexViewOfContract(
      contract({ fields: { contractDate: '2026-12-20', conditionAnnex: { version: 1, filledOn: '2026-12-18', choices: { leak: 'no' }, values: {} } } }),
      CASE,
      '好室包租',
      'condition',
    )!;
    expect(filled.conditionAnnex.choices).toEqual({ leak: 'no' });
    expect(filled.contractDate).toBe('2026-12-20');
    expect(filled.lessorName).toBe('林屋主');
    expect(filled.operatorName).toBe('好室包租');
    expect(filled.caseId).toBe('CASE1');
  });

  it('簽署方式取自合約：沒有紀錄時是電子簽署，紙本簽署的合約是 paper', () => {
    expect(annexViewOfContract(contract({}), CASE, '好室包租', 'condition')?.signingMethod).toBe('online');
    expect(annexViewOfContract(contract({ signing_method: 'paper' }), CASE, '好室包租', 'repair')?.signingMethod).toBe('paper');
  });

  it('包租業的名稱取自合約上的包租業（和 PDF 同一來源），不是組織名稱', () => {
    const view = annexViewOfContract(contract({ fields: { tenantName: '合約上的包租業' } }), CASE, '組織登記名稱', 'repair')!;
    expect(view.operatorName).toBe('合約上的包租業');
    expect(view.host).toBe('組織登記名稱');
  });
});
