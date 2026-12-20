import { describe, expect, it } from 'vitest';
import { externalDone, externalEntryKind, type ExternalLoad } from './handover-external';

// 點交證明「在系統外完成」的入口判斷（#1100，規格 #1028 R11 的第二條路徑）。

const record = { completedOn: '2026-12-10', note: '已在店內簽完', recordedAt: '2026-12-11T00:00:00Z', hasScan: false, scanName: null } as never;
const ready = (over: Partial<Extract<ExternalLoad, { status: 'ready' }>> = {}): ExternalLoad => ({ status: 'ready', record: null, canRecord: true, blocker: null, ...over });

describe('入口顯示', () => {
  it('能記錄時顯示記錄入口', () => expect(externalEntryKind(ready(), null)).toBe('record'));
  it('線上證明簽署中時只說明要先撤回', () => expect(externalEntryKind(ready({ canRecord: false, blocker: 'certificate_signing' }), null)).toBe('signing'));
  it('其他原因不能記錄、讀取中、讀不到時，都沒有入口', () => {
    expect(externalEntryKind(ready({ canRecord: false, blocker: 'wrong_state' }), null)).toBeNull();
    expect(externalEntryKind({ status: 'loading' }, null)).toBeNull();
    expect(externalEntryKind({ status: 'unavailable' }, null)).toBeNull();
  });
  it('已經記錄過（主辦端有全文，或點交資料有摘要）時沒有入口', () => {
    expect(externalEntryKind(ready({ record }), null)).toBeNull();
    expect(externalEntryKind(ready(), { completedOn: '2026-12-10' } as never)).toBeNull();
    expect(externalDone(ready({ record }), null)).toBe(true);
    expect(externalDone({ status: 'unavailable' }, { completedOn: '2026-12-10' } as never)).toBe(true);
    expect(externalDone(ready(), null)).toBe(false);
  });
});
