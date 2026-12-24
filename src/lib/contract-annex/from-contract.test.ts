// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Contract } from '../types';
import { annexViewOfContract } from './from-contract';

// 資料庫的包租合約換成附件頁的資料（#862）。

const CASE = { id: 'CASE1', title: '台北市大安區和平東路二段' };
const WRITER = { canWrite: true };
const contract = (over: { status?: string; templateVersion?: number; fields?: object; type?: string; signing_method?: 'online' | 'paper' | null }) =>
  ({
    id: '01CONTRACT',
    contract_type: over.type ?? 'master_lease',
    status: over.status ?? 'draft',
    signing_method: over.signing_method,
    fields: { templateVersion: over.templateVersion ?? 4, landlordName: '林屋主', landlordEmail: 'lin@example.com', tenantName: '好室包租', tenantEmail: 'b@example.com', ...over.fields },
  }) as unknown as Contract;

describe('annexViewOfContract', () => {
  it('包租契約書範本 v4 起才有附件；v3 以下與其他類型的合約沒有', () => {
    expect(annexViewOfContract(contract({ templateVersion: 3 }), CASE, '好室包租', 'condition', WRITER)).toBeNull();
    expect(annexViewOfContract(contract({ type: 'lease' }), CASE, '好室包租', 'condition', WRITER)).toBeNull();
    expect(annexViewOfContract(contract({}), CASE, '好室包租', 'condition', WRITER)).not.toBeNull();
  });

  it('草稿可以改寫；離開草稿之後不能，且說明原因', () => {
    expect(annexViewOfContract(contract({}), CASE, '好室包租', 'repair', WRITER)).toMatchObject({ editable: true, lockedReason: null, statusLabel: '草稿' });
    for (const status of ['awaiting_landlord', 'awaiting_tenant', 'awaiting_practitioner', 'completed', 'rejected', 'voided']) {
      const view = annexViewOfContract(contract({ status }), CASE, '好室包租', 'repair', WRITER);
      expect(view?.editable, status).toBe(false);
      expect(view?.lockedReason, status).toContain('不能改寫');
      expect(view?.lockedReason, status).toContain('撤回或拒簽之後，複製為新草稿才能重新填寫');
    }
  });

  it('不是草稿而簽署方式是空值（新舊版本交錯留下的）：一律當線上；草稿的空值仍是還沒選（#1137）', () => {
    for (const status of ['awaiting_landlord', 'awaiting_tenant', 'awaiting_practitioner', 'completed', 'rejected', 'voided']) {
      expect(annexViewOfContract(contract({ status, signing_method: null }), CASE, '好室包租', 'condition', WRITER)?.signingMethod, status).toBe('online');
    }
    expect(annexViewOfContract(contract({ status: 'completed', signing_method: 'paper' }), CASE, '好室包租', 'condition', WRITER)?.signingMethod).toBe('paper');
  });

  it('附件內容取自合約欄位，沒填的是官方的空白表單；立約日與當事人也取自合約', () => {
    const blank = annexViewOfContract(contract({}), CASE, '好室包租', 'condition', WRITER)!;
    expect(blank.conditionAnnex.choices).toEqual({});
    expect(blank.repairAnnex.entries).toEqual({});
    expect(blank.contractDate).toBeNull();
    const filled = annexViewOfContract(
      contract({ fields: { contractDate: '2026-12-20', conditionAnnex: { version: 1, filledOn: '2026-12-18', choices: { leak: 'no' }, values: {} } } }),
      CASE,
      '好室包租',
      'condition',
      WRITER,
    )!;
    expect(filled.conditionAnnex.choices).toEqual({ leak: 'no' });
    expect(filled.contractDate).toBe('2026-12-20');
    expect(filled.lessorName).toBe('林屋主');
    expect(filled.operatorName).toBe('好室包租');
    expect(filled.caseId).toBe('CASE1');
  });

  it('簽約日（#1315）：範本 v4 沒有（照舊印立約日）；v5 線上以電子簽署完成之日為準，還沒選是 undecided，紙本是立約日', () => {
    const date = { contractDate: '2026-12-20' };
    expect(annexViewOfContract(contract({ fields: date, signing_method: 'paper' }), CASE, '好室包租', 'repair', WRITER)?.contractDatePrint).toBeNull();
    expect(annexViewOfContract(contract({ templateVersion: 5, fields: date, signing_method: 'online' }), CASE, '好室包租', 'repair', WRITER)?.contractDatePrint).toEqual({ kind: 'electronic' });
    expect(annexViewOfContract(contract({ templateVersion: 5, fields: date, signing_method: null }), CASE, '好室包租', 'repair', WRITER)?.contractDatePrint).toEqual({ kind: 'undecided' });
    expect(annexViewOfContract(contract({ templateVersion: 5, fields: date, signing_method: 'paper' }), CASE, '好室包租', 'repair', WRITER)?.contractDatePrint).toEqual({ kind: 'date', date: '2026-12-20' });
  });

  it('簽署方式取自合約：線上、紙本，還沒選是 null（#1137）', () => {
    expect(annexViewOfContract(contract({ signing_method: null }), CASE, '好室包租', 'condition', WRITER)?.signingMethod).toBeNull();
    expect(annexViewOfContract(contract({ signing_method: 'online' }), CASE, '好室包租', 'condition', WRITER)?.signingMethod).toBe('online');
    expect(annexViewOfContract(contract({ signing_method: 'paper' }), CASE, '好室包租', 'repair', WRITER)?.signingMethod).toBe('paper');
  });

  it('包租業的名稱取自合約上的包租業（和 PDF 同一來源），不是組織名稱', () => {
    const view = annexViewOfContract(contract({ fields: { tenantName: '合約上的包租業' } }), CASE, '組織登記名稱', 'repair', WRITER)!;
    expect(view.operatorName).toBe('合約上的包租業');
    expect(view.host).toBe('組織登記名稱');
  });

  it('草稿但沒有編輯草稿的權限：只看得到內容，不能改寫，說明原因（#1195）', () => {
    for (const kind of ['condition', 'repair'] as const) {
      const view = annexViewOfContract(contract({}), CASE, '好室包租', kind, { canWrite: false });
      expect(view?.editable, kind).toBe(false);
      expect(view?.lockedReason, kind).toContain('沒有編輯草稿的權限');
      expect(view?.statusLabel).toBe('草稿');
    }
  });

  it('有權限的人在已送簽的合約上仍然是鎖住的，說明維持送簽後的原因', () => {
    const view = annexViewOfContract(contract({ status: 'completed' }), CASE, '好室包租', 'repair', { canWrite: true });
    expect(view?.editable).toBe(false);
    expect(view?.lockedReason).toContain('已隨契約書送簽');
  });

  it('範本還沒經法務審閱：帶 PDF 上同一句標示（#1195）', () => {
    const view = annexViewOfContract(contract({ fields: { templateId: 'master-lease-agreement', templateVersion: 4 } }), CASE, '好室包租', 'condition', WRITER);
    expect(view?.legalNotice).toBe('住宅包租契約書範本 v4 未經法務審閱，不得用於正式簽約');
  });
});
