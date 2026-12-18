// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { conditionAnnexIssues } from '../master-lease-annex';
import { repairAnnexIssues } from '../master-lease-annex/repair';
import { annexAccountsFor, demoContractAnnex } from './demo';

// 包租契約書附件一、附件三的畫面資料（#862）。

const TODAY = '2026-12-17';
const open = (code: string, annex: 'condition' | 'repair') => demoContractAnnex(annexAccountsFor(code)[0].email, code, annex, TODAY)!;

describe('附件頁的示範資料', () => {
  it('只有進到契約階段的包租案件有附件頁，其他案件與看不到的帳號是 null', () => {
    for (const code of ['P-03', 'P-04', 'P-05', 'P-06']) expect(open(code, 'condition').caseId).toBe(code);
    for (const code of ['P-01', 'P-02', 'L-05b', 'S-03', 'M-05b', 'R-05b', 'NOPE']) {
      expect(annexAccountsFor(code).length > 0 ? demoContractAnnex(annexAccountsFor(code)[0].email, code, 'condition', TODAY) : null).toBeNull();
    }
    expect(demoContractAnnex('a.admin@example.com', 'P-03', 'condition', TODAY)).toBeNull();
  });

  it('只有草稿可以改寫：送簽之後與完成之後都鎖住', () => {
    expect(open('P-03', 'condition').editable).toBe(true);
    expect(open('P-03', 'condition').lockedReason).toBeNull();
    for (const code of ['P-04', 'P-05', 'P-06']) {
      const view = open(code, 'repair');
      expect(view.editable).toBe(false);
      expect(view.lockedReason).toContain('不能改寫');
    }
  });

  it('送簽之後的內容是填完整的；草稿還有缺漏，畫面要列出來', () => {
    for (const code of ['P-04', 'P-05', 'P-06']) {
      const view = open(code, 'condition');
      expect(conditionAnnexIssues(view.conditionAnnex), code).toEqual([]);
      expect(repairAnnexIssues(view.repairAnnex), code).toEqual([]);
    }
    const draft = open('P-03', 'condition');
    expect(conditionAnnexIssues(draft.conditionAnnex).length).toBeGreaterThan(0);
    expect(repairAnnexIssues(draft.repairAnnex).length).toBeGreaterThan(0);
  });

  it('標題與簽章人照附件：附件一三個人簽，附件三只有出租人簽', () => {
    const one = open('P-04', 'condition');
    expect(one.number).toBe('附件一');
    expect(one.title).toBe('租賃標的現況確認書');
    expect(one.signers).toEqual(['出租人', '包租業', '租賃住宅管理人員']);
    const three = open('P-04', 'repair');
    expect(three.number).toBe('附件三');
    expect(three.title).toBe('出租人負擔修繕費用之項目及範圍確認書');
    expect(three.signers).toEqual(['出租人']);
  });

  it('立約日只在已送簽的案件有；草稿沒有，附件三印底線', () => {
    expect(open('P-03', 'repair').contractDate).toBeNull();
    expect(open('P-04', 'repair').contractDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('文字不出現示範資料的內部代號', () => {
    const view = open('P-04', 'repair');
    expect(JSON.stringify([view.lessorName, view.operatorName, view.caseTitle, view.facts])).not.toMatch(/\b(PT|OW|OP|RE)-[A-Z0-9]/);
  });
});
