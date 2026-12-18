import { describe, expect, it } from 'vitest';
import { caseModel, RENTAL_MODE_LABEL, type CaseState } from './index';

// 資產的管理方（#915）：由案件推導，不另存。管理方是接受委託的業者：委託管理、委託租賃、包租的主辦組織。
// 租賃案件與轉租案件的主辦組織不是管理方。草稿還沒有決定任何事，已結束的案件不再有效，兩者都不算。

const c = (caseKind: string, state: CaseState, hostOrgName: string) => ({ caseKind, state, hostOrgName });

describe('deriveManagers', () => {
  it('列出生效中與簽署中的委託方，附案件名稱', () => {
    expect(caseModel.deriveManagers([c('management', 'active', '安家租賃'), c('letting_mandate', 'signing', '大城經紀')])).toEqual([
      { hostOrgName: '安家租賃', caseName: '委託管理案件' },
      { hostOrgName: '大城經紀', caseName: '委託租賃案件' },
    ]);
  });

  it('租賃案件與轉租案件的主辦不是管理方', () => {
    expect(caseModel.deriveManagers([c('lease', 'active', '好居'), c('sublease', 'active', '好室包租')])).toEqual([]);
  });

  it('草稿與已結束的委託不算', () => {
    const rows = [c('management', 'draft', 'A'), c('management', 'closed', 'B'), c('letting_mandate', 'terminated', 'C'), c('master_lease', 'expired', 'D'), c('master_lease', 'aborted', 'E')];
    expect(caseModel.deriveManagers(rows)).toEqual([]);
  });

  it('同一個組織同一種委託有兩件時只列一次', () => {
    expect(caseModel.deriveManagers([c('management', 'active', 'A'), c('management', 'move_out', 'A')])).toEqual([{ hostOrgName: 'A', caseName: '委託管理案件' }]);
  });

  it('同一個組織接了兩種委託時各列一次', () => {
    expect(caseModel.deriveManagers([c('management', 'active', 'A'), c('letting_mandate', 'active', 'A')]).map((m) => m.caseName)).toEqual(['委託管理案件', '委託租賃案件']);
  });
});

describe('RENTAL_MODE_LABEL', () => {
  it('五種出租方式各有畫面名稱', () => {
    expect(RENTAL_MODE_LABEL).toEqual({ self: '自己出租', letting_only: '純代租', management_only: '純代管', letting_and_management: '代租代管', master_lease: '包租包管' });
  });
});
