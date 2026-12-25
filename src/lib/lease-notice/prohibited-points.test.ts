import { describe, expect, it } from 'vitest';
import type { ContractType } from '../labels';
import type { ContractFields } from '../types';
import { extraTermsNotice } from './prohibited-points';

// 其他約定事項的提醒（#1492）：有填文字就提醒公告不得記載的項目，不判斷寫了什麼，不擋送簽。

const fields = (templateVersion: number, extra: string) => ({ templateVersion, extra }) as unknown as ContractFields;

describe('extraTermsNotice', () => {
  it.each([
    ['lease', 7, 10, '不得記載承租人不得申請租金補貼。'],
    ['master_lease', 6, 7, '不得約定出租人須繳回契約書'],
    ['sublease', 5, 10, '不得約定應由包租業或租賃住宅所有權人負擔之稅賦，若較出租前增加時，其增加部分由承租人負擔'],
  ] as [ContractType, number, number, string][])('%s v%i：有填文字時列出這一份公告的 %i 項', (type, version, count, item) => {
    const notice = extraTermsNotice(type, fields(version, '得飼養觀賞魚。'));
    expect(notice).toMatchObject({ code: 'extra_terms_prohibited_points' });
    expect(notice!.items).toHaveLength(count);
    expect(notice!.items).toContain(item);
    expect(notice!.message).toContain('其他約定事項');
  });

  it('沒填或只有空白：沒有提醒', () => {
    for (const extra of ['', ' \n ']) expect(extraTermsNotice('lease', fields(7, extra))).toBeNull();
  });

  it.each([['lease', 6], ['master_lease', 5], ['sublease', 4], ['management', 6], ['letting_mandate', 1]] as [ContractType, number][])('%s v%i：不在範圍，沒有提醒', (type, version) => {
    expect(extraTermsNotice(type, fields(version, '其他約定'))).toBeNull();
  });
});
