import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 舊合約快照欄位名的守門（MIL-203，ADR-0006）。
// 2026-11-28 以前建立的合約，`fields.routing` 存舊形狀，合約不可變所以不改寫。
// 只有轉接檔 legacy-routing-snapshot.ts 認得舊欄位名，其他程式只看新形狀（案件種類加是否有經紀業者居間）。
// 測試檔與 fixture 檔造舊資料時需要這個欄位名，所以放行。
// 欄位名用字串拼接組出，本檔才不含完整寫法。

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SRC = join(ROOT, 'src');
const LEGACY_FIELD = 'lessee' + 'IsMasterLessor';

const ADAPTER = 'src/lib/signature-routing/legacy-routing-snapshot.ts';
const isTestOrFixture = (path: string) => /\.(test|fixture)\.(ts|tsx)$/.test(path);

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listFiles(full);
    return /\.(ts|tsx|mjs|js)$/.test(name) ? [full] : [];
  });
}

const rel = (file: string) => relative(ROOT, file).split(sep).join('/');

describe('舊快照的欄位名只出現在轉接檔與測試', () => {
  const files = listFiles(SRC).map(rel);

  it('掃得到檔案，轉接檔存在', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain(ADAPTER);
  });

  it('轉接檔認得舊欄位名', () => {
    expect(readFileSync(join(ROOT, ADAPTER), 'utf8')).toContain(LEGACY_FIELD);
  });

  it('其他非測試檔不得出現舊欄位名', () => {
    const offenders = files
      .filter((file) => file !== ADAPTER && !isTestOrFixture(file))
      .flatMap((file) =>
        readFileSync(join(ROOT, file), 'utf8')
          .split('\n')
          .flatMap((text, i) => (text.includes(LEGACY_FIELD) ? [`${file}:${i + 1}`] : [])),
      );
    expect(offenders, `這些位置出現舊快照欄位名，改讀案件種類，或把舊形狀的處理放進轉接檔：\n${offenders.join('\n')}`).toEqual([]);
  });
});
