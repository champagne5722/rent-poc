import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 原始文字用詞檢查（MIL-194）：src 的所有文字檔與全部 migration，不得出現 GLOSSARY.md `_Avoid_` 欄的舊用詞。
// 與 legacy-terms.lint.test.ts 不同：這裡掃原始文字，涵蓋註解、測試名稱、README 與 SQL。
// 詞用字串拼接組出，讓本檔不含完整寫法，不需要把自己列為例外。
// 加詞的條件：GLOSSARY.md 的 `_Avoid_` 欄有這個詞，而且 src 與 migration 現況零命中。
// 「錨點」兩字單獨出現很多次（表名 registry.anchors 的說明），所以只比對完整詞。

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SRC = join(ROOT, 'src');
const MIGRATIONS = join(ROOT, 'db', 'migrations');

const RAW_TEXT_TERMS: readonly { term: string; use: string }[] = [
  { term: '產權' + '錨點', use: '物件' },
  { term: '物件' + '清單', use: '物件列表' },
  { term: '房' + '源', use: '物件' },
  { term: '代管' + '方', use: '受託人或委託管理的對象（用法定稱謂）' },
];

const TEXT_EXTENSIONS = /\.(ts|tsx|css|md|json|csv|sql|mjs|js|svg|html|txt)$/;

function listFiles(dir: string, accept: (name: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listFiles(full, accept);
    return accept(name) ? [full] : [];
  });
}

interface RawHit {
  file: string;
  line: number;
  term: string;
  use: string;
}

function findRawTermHits(file: string, content: string): RawHit[] {
  const hits: RawHit[] = [];
  content.split('\n').forEach((text, i) => {
    for (const { term, use } of RAW_TEXT_TERMS) {
      if (text.includes(term)) hits.push({ file, line: i + 1, term, use });
    }
  });
  return hits;
}

const rel = (f: string) => relative(ROOT, f).split(sep).join('/');
const format = (h: RawHit) => `${h.file}:${h.line} 「${h.term}」改用「${h.use}」`;

describe('原始文字不含舊用詞', () => {
  const srcFiles = listFiles(SRC, (n) => TEXT_EXTENSIONS.test(n));
  const migrations = listFiles(MIGRATIONS, (n) => n.endsWith('.sql'));

  it('檢查器認得舊用詞（自我測試）', () => {
    for (const { term } of RAW_TEXT_TERMS) {
      expect(findRawTermHits('x.ts', `// 前${term}後`)).toHaveLength(1);
    }
    expect(findRawTermHits('x.ts', '// 錨點與物件')).toEqual([]);
  });

  it('有掃到 src 底下的檔案', () => {
    expect(srcFiles.length).toBeGreaterThan(500);
    expect(srcFiles.some((f) => f.endsWith('.md'))).toBe(true);
  });

  it('有掃到 migration', () => {
    expect(migrations.length).toBeGreaterThan(10);
  });

  it('src 沒有任何舊用詞', () => {
    const hits = srcFiles.flatMap((f) => findRawTermHits(rel(f), readFileSync(f, 'utf8')));
    expect(hits.map(format)).toEqual([]);
  });

  it('migration 沒有任何舊用詞', () => {
    const hits = migrations.flatMap((f) => findRawTermHits(rel(f), readFileSync(f, 'utf8')));
    expect(hits.map(format)).toEqual([]);
  });
});
