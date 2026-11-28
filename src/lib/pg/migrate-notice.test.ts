import { describe, expect, it } from 'vitest';
import { createNoticePrinter, formatMigrationNotice } from './migrate-notice';

// MIL-234：NOTICE 轉成一行文字的純函式。不需要資料庫。
// 接真實 PostgreSQL 的證明在 migrate-notice.pg.test.ts。

describe('formatMigrationNotice', () => {
  it('NOTICE 印成 [檔名] NOTICE: 文字', () => {
    expect(formatMigrationNotice('0089_x.sql', { severity: 'NOTICE', message: '登記 3 筆' })).toBe(
      '[0089_x.sql] NOTICE: 登記 3 筆',
    );
  });

  it('WARNING 也印', () => {
    expect(formatMigrationNotice('0089_x.sql', { severity: 'WARNING', message: '略過 2 筆' })).toBe(
      '[0089_x.sql] WARNING: 略過 2 筆',
    );
  });

  it('INFO、LOG、DEBUG 不印', () => {
    for (const severity of ['INFO', 'LOG', 'DEBUG', 'DEBUG1', '']) {
      expect(formatMigrationNotice('0089_x.sql', { severity, message: 'x' })).toBeNull();
    }
    expect(formatMigrationNotice('0089_x.sql', { message: 'x' })).toBeNull();
  });

  it('訊息內的換行收成一個空白，一則一行，行首不會出現 ::', () => {
    const line = formatMigrationNotice('0089_x.sql', { severity: 'NOTICE', message: '第一行\n::error::第二行\r\n  第三行' });
    expect(line).toBe('[0089_x.sql] NOTICE: 第一行 ::error::第二行 第三行');
    expect(line).not.toContain('\n');
    expect(line!.startsWith('::')).toBe(false);
  });

  it('沒有檔名時用 migrate 當標籤', () => {
    expect(formatMigrationNotice(null, { severity: 'NOTICE', message: 'schema 已存在' })).toBe('[migrate] NOTICE: schema 已存在');
  });
});

describe('createNoticePrinter', () => {
  it('每則 NOTICE 標的是目前執行的檔案', () => {
    const lines: string[] = [];
    const printer = createNoticePrinter((line) => lines.push(line));
    printer.onNotice({ severity: 'NOTICE', message: '建立紀錄表' });
    printer.onStart('0001_a.sql');
    printer.onNotice({ severity: 'NOTICE', message: '甲 1 筆' });
    printer.onNotice({ severity: 'LOG', message: '不印' });
    printer.onStart('0002_b.sql');
    printer.onNotice({ severity: 'WARNING', message: '乙 2 筆' });
    expect(lines).toEqual([
      '[migrate] NOTICE: 建立紀錄表',
      '[0001_a.sql] NOTICE: 甲 1 筆',
      '[0002_b.sql] WARNING: 乙 2 筆',
    ]);
  });

  it('沒有 NOTICE 時什麼都不印', () => {
    const lines: string[] = [];
    const printer = createNoticePrinter((line) => lines.push(line));
    printer.onStart('0001_a.sql');
    expect(lines).toEqual([]);
  });
});
