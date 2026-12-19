// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { dateRangeText } from '@/lib/list-workspace/date-range';
import { DateRangeFields } from './DateRangeEditor';

// 日期區間的元件測試（#954）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查；實際輸入與清除的操作在 e2e 與瀏覽器檢查。
const render = (value: unknown) => renderToStaticMarkup(createElement(DateRangeFields, { value, onChange: () => undefined, onSubmit: () => undefined }));

describe('DateRangeFields', () => {
  it('起日與迄日是原生日期輸入，有名稱，可用鍵盤直接輸入', () => {
    const html = render(['2026-12-01', '2026-12-31']);
    expect(html).toMatch(/<input[^>]*type="date"[^>]*aria-label="起日"[^>]*value="2026-12-01"|<input[^>]*aria-label="起日"[^>]*type="date"/);
    expect(html).toContain('value="2026-12-31"');
    expect(html).toContain('aria-label="迄日"');
  });
  it('完整的區間沒有提示', () => {
    const html = render(['2026-12-01', '2026-12-31']);
    expect(html).not.toContain('條件未完成');
    expect(html).not.toContain('迄日不得早於起日');
  });
  it('只填一個日期：寫「條件未完成」，保留已填的值', () => {
    const html = render(['2026-12-01', undefined]);
    expect(html).toContain('條件未完成');
    expect(html).toContain('value="2026-12-01"');
  });
  it('迄日早於起日：欄位旁寫原因並標示錯誤，保留輸入值', () => {
    const html = render(['2026-12-31', '2026-12-01']);
    expect(html).toContain('迄日不得早於起日');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('value="2026-12-31"');
    expect(html).toContain('value="2026-12-01"');
  });
  it('還沒輸入任何日期時不寫提示；年份限四位數', () => {
    const html = render(undefined);
    expect(html).not.toContain('條件未完成');
    expect(html).toContain('max="9999-12-31"');
  });
  it('有輸入才出現清除，沒輸入沒有', () => {
    expect(render(['2026-12-01', undefined])).toContain('清除日期');
    expect(render(undefined)).not.toContain('清除日期');
  });
});

describe('dateRangeText', () => {
  it('標籤文字：完整是「起 至 迄」，其他是「條件未完成」', () => {
    expect(dateRangeText(['2026-12-01', '2026-12-31'])).toBe('2026-12-01 至 2026-12-31');
    expect(dateRangeText(['2026-12-01', undefined])).toBe('條件未完成');
    expect(dateRangeText(['2026-12-31', '2026-12-01'])).toBe('條件未完成');
    expect(dateRangeText(undefined)).toBe('條件未完成');
  });
});
