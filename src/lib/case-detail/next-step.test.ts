import { describe, expect, it } from 'vitest';
import type { CaseDetailItem } from './view';
import { caseDetailNextStep, mandateNextStep, memberNextStep, nextStepOf } from './next-step';

// 新版案件詳情的「下一步」（#913、#1044、#1353）：正式頁與展示站的原型共用這一份規則，原型不抄一份。
const item = (over: Partial<CaseDetailItem>): CaseDetailItem =>
  ({ requirementKey: 'lease.contract', title: '住宅租賃契約書', required: true, status: 'todo', statusLabel: '還沒開始', tone: 'todo', next: '完成合約內容', documentId: null, ...over }) as CaseDetailItem;

describe('案件詳情的下一步', () => {
  it('被前提擋住時寫等哪一件生效', () => {
    expect(nextStepOf('draft', 'documents', ['包租案件'], [item({})])).toEqual({ headline: '等包租案件生效', owner: null, tone: 'warning' });
  });

  it('草稿寫第一個還沒完成的項目與它的下一步', () => {
    expect(nextStepOf('draft', 'documents', [], [item({ status: 'done', title: '甲' }), item({ title: '乙', next: '送簽' })]).headline).toBe('乙：送簽');
  });

  it('已放棄、生效中、已結束各有自己的說法', () => {
    expect(nextStepOf('aborted', 'ended', [], []).headline).toBe('案件已放棄');
    expect(nextStepOf('active', 'ongoing', [], []).headline).toBe('生效中，沒有待處理的項目');
    expect(nextStepOf('closed', 'ended', [], []).headline).toBe('案件已結束');
    expect(nextStepOf('draft', 'documents', [], []).headline).toBe('沒有待處理的項目');
  });

  it('委託管理與委託租賃結束後寫到期或終止', () => {
    expect(mandateNextStep('expired').headline).toBe('委託已到期，案件已結束');
    expect(caseDetailNextStep({ kind: 'management', state: 'terminated', step: 'ended', waiting: [], items: [] }).headline).toBe('委託已終止，案件已結束');
    expect(caseDetailNextStep({ kind: 'letting_mandate', state: 'expired', step: 'ended', waiting: [], items: [] }).headline).toBe('委託已到期，案件已結束');
    // 其他種類與委託生效中照一般的規則
    expect(caseDetailNextStep({ kind: 'lease', state: 'closed', step: 'ended', waiting: [], items: [] }).headline).toBe('案件已結束');
    expect(caseDetailNextStep({ kind: 'management', state: 'active', step: 'ongoing', waiting: [], items: [] }).headline).toBe('生效中，沒有待處理的項目');
  });

  it('案件成員身分寫案件狀態，文件項目由主辦組織處理', () => {
    expect(memberNextStep('signing')).toEqual({ headline: '案件簽署中，文件項目由主辦組織處理', owner: null, tone: 'progress' });
  });
});
