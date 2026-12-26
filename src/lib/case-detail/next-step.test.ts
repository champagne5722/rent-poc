import { describe, expect, it } from 'vitest';
import type { CaseState, SpineStep } from '../case-model';
import type { CaseDetailItem } from './view';
import { caseDetailNextStep, mandateNextStep, memberNextStep, nextStepOf } from './next-step';

// 新版案件詳情的「下一步」（#913、#1044、#1353）：正式頁與展示站的原型共用這一份規則，原型不抄一份。
const item = (over: Partial<CaseDetailItem>): CaseDetailItem =>
  ({ requirementKey: 'lease.contract', title: '住宅租賃契約書', required: true, status: 'todo', statusLabel: '還沒開始', tone: 'todo', next: '完成合約內容', documentId: null, ...over }) as CaseDetailItem;

describe('案件詳情的下一步', () => {
  it('被前提擋住時寫等哪一件生效', () => {
    expect(nextStepOf('draft', 'documents', ['包租案件'], [item({})])).toEqual({ headline: '等包租案件生效', owner: null, tone: 'warning' });
  });

  it('前提已經結束時不寫等它生效，寫接下來能做什麼（#1675）', () => {
    const step = (waiting: string[], inSigning: boolean) => nextStepOf('signing', 'documents', waiting, [item({})], { names: ['委託管理案件'], inSigning });
    expect(step(['委託管理案件'], true)).toEqual({ headline: '委託管理案件已結束。不再進行時，先撤回簽署中的文件，再放棄案件', owner: null, tone: 'warning' });
    expect(step(['委託管理案件', '委託租賃案件'], false).headline).toBe('委託管理案件已結束。不再進行時，可以放棄案件');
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

  // #1394 留言 8038653305：退租中與結算中還沒結案，「下一步」寫還要做的事，文字用舊版（case-next-step.ts）主辦組織的標題；兩者的骨幹步驟都是 ended
  it('退租中與結算中的下一步寫還要做的事，不寫案件已結束（#1394）', () => {
    expect(caseDetailNextStep({ kind: 'lease', state: 'move_out', step: 'ended', waiting: [], items: [] }).headline).toBe('完成退租點交');
    expect(caseDetailNextStep({ kind: 'lease', state: 'settling', step: 'ended', waiting: [], items: [] }).headline).toBe('在系統外完成結算後，到「系統外結算」記錄並結案');
    expect(nextStepOf('move_out', 'ended', [], []).headline).toBe('完成退租點交');
    expect(nextStepOf('settling', 'ended', [], []).headline).toBe('在系統外完成結算後，到「系統外結算」記錄並結案');
  });

  it('九種案件狀態各自的下一步直接寫出，還沒結案的狀態都不寫已結束（#1394）', () => {
    const doc = [item({ title: '住宅租賃契約書', next: '等簽署完成' })];
    const cases: [CaseState, SpineStep, string][] = [
      ['draft', 'documents', '住宅租賃契約書：等簽署完成'],
      ['signing', 'documents', '住宅租賃契約書：等簽署完成'],
      ['active', 'ongoing', '生效中，沒有待處理的項目'],
      ['move_out', 'ended', '完成退租點交'],
      ['settling', 'ended', '在系統外完成結算後，到「系統外結算」記錄並結案'],
      ['closed', 'ended', '案件已結束'],
      ['aborted', 'ended', '案件已放棄'],
    ];
    for (const [state, step, headline] of cases) {
      const actual = nextStepOf(state, step, [], doc).headline;
      expect(actual, state).toBe(headline);
      if (['draft', 'signing', 'active', 'move_out', 'settling'].includes(state)) expect(actual, state).not.toContain('已結束');
    }
    expect(caseDetailNextStep({ kind: 'management', state: 'terminated', step: 'ended', waiting: [], items: [] }).headline).toBe('委託已終止，案件已結束');
    expect(caseDetailNextStep({ kind: 'letting_mandate', state: 'expired', step: 'ended', waiting: [], items: [] }).headline).toBe('委託已到期，案件已結束');
  });
});
