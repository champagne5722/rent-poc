import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// #1793：帳務的規則在交易提交時驗（延遲的約束觸發器，migration 0060、0622）。提前觸發檢查之後再寫，後面的寫入可能不會再驗，
// 所以正式程式不得改約束的檢查時機。測試要停在「檢查過、還沒提交」的時候得用。

const ROOT = path.join(__dirname, '..', '..', '..');
const FORBIDDEN = /\bSET\s+CONSTRAINTS\b/i;

const files = ['src', 'scripts', 'db/migrations'].flatMap((dir) =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(ts|tsx|mts|js|mjs|sql|sh)$/.test(name) && !/\.test\.\w+$/.test(name) && !name.includes('node_modules'))
    .map((name) => path.join(dir, name)),
);

describe('正式程式不得改約束的檢查時機（#1793）', () => {
  it('src、scripts 與 migration 沒有 SET CONSTRAINTS', () => {
    expect(files.filter((file) => FORBIDDEN.test(readFileSync(path.join(ROOT, file), 'utf8')))).toEqual([]);
  });

  it('掃描本身有效：認得寫法，也掃到寫帳與 migration 的檔', () => {
    expect(FORBIDDEN.test('await tx.query(`set  constraints ALL IMMEDIATE`)')).toBe(true);
    expect(files).toEqual(expect.arrayContaining(['src/lib/ledger/post.ts', 'db/migrations/0622_receipt_limits.sql']));
  });
});
