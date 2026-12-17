import { describe, expect, it } from 'vitest';
import { parseViewingInput, viewingTimeFieldValue, viewingTimeFromField, viewingTimeLong, viewingTimeShort } from './viewing-input';

// 看屋時間的檢查與台北時間的顯示（#869）。

const now = new Date('2026-12-18T04:00:00.000Z');

describe('看屋時間的檢查', () => {
  it('台北時間的欄位值轉成時間點，地點去掉換行', () => {
    const result = parseViewingInput({ viewing_at: viewingTimeFromField('2026-12-20T14:00'), viewing_place: ' 大安站\n2 號出口 ' }, now);
    expect(result).toEqual({ ok: true, value: { viewing_at: '2026-12-20T06:00:00.000Z', viewing_place: '大安站 2 號出口' } });
  });

  it('正好是現在或更早時擋下', () => {
    const at = (viewing_at: string) => parseViewingInput({ viewing_at, viewing_place: '門口' }, now);
    expect(at('2026-12-18T12:00:00+08:00')).toEqual({ ok: false, errors: { viewing_at: '看屋時間必須晚於現在' } });
    expect(at('2026-12-18T12:01:00+08:00').ok).toBe(true);
  });

  it('兩個欄位都錯時，各自回一個錯誤', () => {
    expect(parseViewingInput(null, now)).toEqual({ ok: false, errors: { viewing_at: '請填看屋的日期與時間', viewing_place: '請填會合地點' } });
  });
});

describe('看屋時間的顯示', () => {
  it('跨日的時間用台北的日期與星期', () => {
    // UTC 12/19 16:30 是台北 12/20（星期日）00:30
    const iso = '2026-12-19T16:30:00.000Z';
    expect(viewingTimeLong(iso)).toBe('2026 年 12 月 20 日（星期日）00:30');
    expect(viewingTimeShort(iso)).toBe('2026/12/20（日）00:30');
    expect(viewingTimeFieldValue(iso)).toBe('2026-12-20T00:30');
  });
});
