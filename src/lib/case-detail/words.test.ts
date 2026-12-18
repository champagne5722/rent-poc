import { describe, expect, it } from 'vitest';
import type { DocumentItem, DocumentStatus, DocumentStatusReason } from '../case-model';
import { documentNextStep, documentTone, type WordsContext } from './words';

// 案件詳情的文件項目寫法（#874）：狀態與原因由 case-model 推導，這裡只把它們寫成一句下一步。

const item = (status: DocumentStatus, reason: DocumentStatusReason | null, title = '住宅租賃契約書'): DocumentItem => ({
  requirementKey: 'lease.contract',
  documentType: 'contract',
  title,
  step: 'documents',
  required: true,
  status,
  reason,
});

const ctx: WordsContext = {
  titleOf: (key) => (key === 'lease.co_owner_consent' ? '共有人同意書' : undefined),
  waitingOn: { managed_under: '委託管理案件', sublet_under: '包租案件', brokered_under: '委託租賃案件（別家業者）' },
  day: (date) => date,
};

describe('文件項目的下一步', () => {
  it('已完成與不適用沒有下一步', () => {
    expect(documentNextStep(item('done', null), ctx)).toBeNull();
    expect(documentNextStep(item('not_applicable', { type: 'condition_off' }), ctx)).toBeNull();
  });

  it('被前提擋住：寫出等哪一件案件生效，前提屬於別家業者時加註', () => {
    expect(documentNextStep(item('blocked', { type: 'prerequisite', links: ['managed_under'] }), ctx)).toBe('等委託管理案件生效');
    expect(documentNextStep(item('blocked', { type: 'prerequisite', links: ['managed_under', 'brokered_under'] }), ctx)).toBe('等委託管理案件、委託租賃案件（別家業者）生效');
  });

  it('被別的文件擋住：寫出等哪一份文件完成', () => {
    expect(documentNextStep(item('blocked', { type: 'document', requirementKey: 'lease.co_owner_consent' }), ctx)).toBe('等「共有人同意書」完成');
  });

  it('被當事人與案件狀態擋住', () => {
    expect(documentNextStep(item('blocked', { type: 'parties_not_confirmed' }), ctx)).toBe('先確認當事人');
    expect(documentNextStep(item('blocked', { type: 'case_not_active' }), ctx)).toBe('案件生效後才能做');
  });

  it('待準備：沒有原因時準備文件；未交付時先填交付日；被拒簽或作廢時重做', () => {
    expect(documentNextStep(item('todo', null), ctx)).toBe('準備這份文件');
    expect(documentNextStep(item('todo', { type: 'not_delivered' }), ctx)).toBe('先填寫契約的交付日');
    expect(documentNextStep(item('todo', { type: 'redo', outcome: 'declined' }), ctx)).toBe('上一份被拒簽，重新準備後再送簽');
    expect(documentNextStep(item('todo', { type: 'redo', outcome: 'voided' }), ctx)).toBe('上一份已作廢，重新準備後再送簽');
  });

  it('審閱期中寫幾號起可簽，日期照呼叫端平移', () => {
    const shifted: WordsContext = { ...ctx, day: () => '2027-01-05' };
    expect(documentNextStep(item('in_review', { type: 'signable_on', date: '2026-12-20' }), shifted)).toBe('2027-01-05 起可簽署');
  });

  it('待送簽與簽署中', () => {
    expect(documentNextStep(item('ready', null), ctx)).toBe('可以送簽');
    expect(documentNextStep(item('signing', null), ctx)).toBe('等簽署完成');
  });
});

describe('文件項目的圖示狀態', () => {
  it('已完成是 done，被擋住是 todo，被拒簽或作廢重做是 error，其餘是 current', () => {
    expect(documentTone(item('done', null))).toBe('done');
    expect(documentTone(item('blocked', { type: 'parties_not_confirmed' }))).toBe('todo');
    expect(documentTone(item('todo', { type: 'redo', outcome: 'declined' }))).toBe('error');
    expect(documentTone(item('todo', null))).toBe('current');
    expect(documentTone(item('ready', null))).toBe('current');
    expect(documentTone(item('signing', null))).toBe('current');
    expect(documentTone(item('in_review', { type: 'signable_on', date: '2026-12-20' }))).toBe('current');
  });
});
