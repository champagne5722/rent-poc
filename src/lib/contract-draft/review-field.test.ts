import { describe, expect, it } from 'vitest';
import type { Contract } from '@/lib/types';
import { reviewPeriodSendReasons } from '@/lib/send-preconditions';
import { afterRecorded, afterReviewReadback, decideReviewCommit, reviewDateFromReadback, reviewMissingItem, reviewRecordedMessage } from './review-field';

// 交付契約全文日期欄的行為（#1164）：輸入完成才記錄、不得晚於今天、被清空的提示、依合約種類判斷送簽阻擋。

const TODAY = '2026-12-21';
const c = (type: Contract['contract_type'], on: string | null) => ({ contract_type: type, review_delivered_on: on }) as Pick<Contract, 'contract_type' | 'review_delivered_on'>;

describe('decideReviewCommit：離開欄位或輸入完成時才決定要不要記錄', () => {
  it('空白不記錄', () => expect(decideReviewCommit({ draft: '', recorded: null, today: TODAY })).toEqual({ kind: 'skip' }));
  it('和已記錄的相同不再送出', () => expect(decideReviewCommit({ draft: '2026-12-01', recorded: '2026-12-01', today: TODAY })).toEqual({ kind: 'skip' }));
  it('今天與更早的日期照記錄', () => {
    expect(decideReviewCommit({ draft: TODAY, recorded: null, today: TODAY })).toEqual({ kind: 'record', date: TODAY });
    expect(decideReviewCommit({ draft: '2026-12-01', recorded: TODAY, today: TODAY })).toEqual({ kind: 'record', date: '2026-12-01' });
  });
  it('晚於今天不送出，回錯誤文字', () => {
    expect(decideReviewCommit({ draft: '2026-12-22', recorded: null, today: TODAY })).toEqual({ kind: 'error', message: '交付日不得晚於今天，請選擇今天或更早的日期。' });
  });
  it('不是日曆日不送出', () => {
    expect(decideReviewCommit({ draft: '2026-02-31', recorded: null, today: TODAY })).toEqual({ kind: 'error', message: '請選擇有效的日期。' });
  });
});

describe('交付日被清空的提示', () => {
  const on = { on: '2026-12-01', at: '2026-12-02T01:00:00.000Z', cleared: false };
  it('讀回變成沒有交付日：清空並標記 cleared', () => expect(afterReviewReadback(on, null)).toEqual({ on: null, at: null, cleared: true }));
  it('讀回仍是原日期：不變', () => expect(afterReviewReadback(on, '2026-12-01')).toEqual(on));
  it('讀回的日期和畫面上不同：換成讀回的日期，舊的記錄時間不保留', () => expect(afterReviewReadback(on, '2026-12-05')).toEqual({ on: '2026-12-05', at: null, cleared: false }));
  it('本來就沒有交付日：不標 cleared', () => expect(afterReviewReadback({ on: null, at: null, cleared: false }, null).cleared).toBe(false));
  it('重新記錄後清掉 cleared', () => expect(afterRecorded('2026-12-03', '2026-12-05T00:00:00.000Z')).toEqual({ on: '2026-12-03', at: '2026-12-05T00:00:00.000Z', cleared: false }));
});

describe('reviewMissingItem：和送簽 API 的審閱期判斷一致', () => {
  const now = new Date('2026-12-21T12:00:00+08:00');
  it('包租沒有交付日也不列入', () => expect(reviewMissingItem(c('master_lease', null), 'online', now)).toBeNull());
  it('租賃沒有交付日：列入', () => expect(reviewMissingItem(c('lease', null), 'online', now)?.text).toBe('還沒記錄交付契約全文的日期'));
  it('審閱期未滿：列入並寫可簽日', () => expect(reviewMissingItem(c('lease', '2026-12-20'), 'online', now)?.text).toBe('審閱期還沒滿，最早 12 月 24 日能送簽。'));
  it('審閱期已滿：不列入', () => expect(reviewMissingItem(c('lease', '2026-12-10'), 'online', now)).toBeNull());
  it('紙本不受審閱期管', () => expect(reviewMissingItem(c('lease', null), 'paper', now)).toBeNull());
  it('還沒選簽署方式：審閱期只擋線上，不列入（#1137）', () => expect(reviewMissingItem(c('lease', null), null, now)).toBeNull());
  it('每一種合約種類的結果都和 reviewPeriodSendReasons 一致', () => {
    for (const type of ['lease', 'sublease', 'management', 'letting_mandate', 'master_lease'] as const)
      for (const on of [null, '2026-12-20', '2026-12-10'])
        expect(reviewMissingItem(c(type, on), 'online', now) !== null, `${type} ${on}`).toBe(reviewPeriodSendReasons(c(type, on), now).length > 0);
  });
});

describe('reviewDateFromReadback（#1282）', () => {
  it('讀回期間沒有新記錄：採用讀回的交付日，包括被清空的 null', () => {
    expect(reviewDateFromReadback({ revisionAtStart: 2, revisionNow: 2, readback: null })).toBeNull();
    expect(reviewDateFromReadback({ revisionAtStart: 2, revisionNow: 2, readback: '2026-12-20' })).toBe('2026-12-20');
  });
  it('讀回期間記錄了新的交付日：讀回的是舊的，不採用，不蓋掉剛記錄的', () => {
    expect(reviewDateFromReadback({ revisionAtStart: 2, revisionNow: 3, readback: null })).toBeUndefined();
  });
});

describe('reviewRecordedMessage：記錄交付日之後的提示，跟著目前的簽署方式與目前的交付日（#1137）', () => {
  const recorded = '2026-12-01';
  const msg = (method: 'online' | 'paper' | null, currentOn: string | null = recorded, on: string | null = recorded) => reviewRecordedMessage({ recordedOn: on, currentOn, method });

  it('線上：寫可簽日', () => expect(msg('online')).toBe('已記錄。2026-12-05 起可以送簽。'));
  it('紙本與還沒選：只寫已記錄，不寫可簽日', () => {
    expect(msg('paper')).toBe('已記錄。');
    expect(msg(null)).toBe('已記錄。');
  });
  it('線上記錄後改選紙本：可簽日消失；再改回線上：可簽日回來，日期用記錄的交付日算', () => {
    expect(msg('online')).toContain('2026-12-05 起可以送簽');
    expect(msg('paper')).not.toContain('可以送簽');
    expect(msg('online')).toBe('已記錄。2026-12-05 起可以送簽。');
  });
  it('紙本記錄後改選線上：補上可簽日', () => expect(msg('online')).toBe('已記錄。2026-12-05 起可以送簽。'));
  it('沒有剛記錄的日期，或交付日之後被清空、改掉：沒有提示', () => {
    expect(msg('online', recorded, null)).toBeNull();
    expect(msg('online', null)).toBeNull();
    expect(msg('online', '2026-12-10')).toBeNull();
  });
});
