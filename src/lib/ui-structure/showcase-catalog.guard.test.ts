import { describe, expect, it } from 'vitest';
import { CATALOG, CATALOG_DIRS, catalogDiff } from '@/lib/design-system/catalog';
import { SPECIMEN_IDS } from '@/components/reui/showcase/specimen-ids';
import { listFiles } from './source-scan';

// 設計系統展示站不過期（#1132）：展示站的清單（src/lib/design-system/catalog.ts）與 ui、patterns、templates 的實際檔案比對。
// 新增基礎元件、組合元件或版型而沒有在展示站登記時，這支測試失敗。

const actual = () => CATALOG_DIRS.flatMap((dir) => listFiles(dir, (p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.endsWith('.d.ts')));

describe('展示站的清單與實際檔案一致', () => {
  it('每個基礎元件、組合元件、版型的檔案都在展示站登記，登記的檔案都存在', () => {
    const { missing, stale } = catalogDiff(actual(), CATALOG);
    expect(missing, `這些檔案沒有在展示站登記：${missing.join('、')}。改法：在 src/lib/design-system/catalog.ts 加一筆。`).toEqual([]);
    expect(stale, `展示站登記了不存在的檔案：${stale.join('、')}`).toEqual([]);
  });

  it('網址代號不重複', () => {
    const ids = CATALOG.map((e) => e.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it('每個基礎元件與組合元件都有展示（src/components/reui/showcase）', () => {
    const shown = new Set<string>(SPECIMEN_IDS);
    const lacking = CATALOG.filter((e) => e.layer !== 'templates' && !shown.has(e.id)).map((e) => e.id);
    expect(lacking, `這些元件沒有展示：${lacking.join('、')}`).toEqual([]);
  });

  it('每一筆都寫了守住它的檢查', () => {
    expect(CATALOG.filter((e) => e.guards.length === 0).map((e) => e.id)).toEqual([]);
  });

  describe('判斷：抓得到該抓的', () => {
    const entry = (file: string) => ({ id: file, name: file, file, layer: 'ui' as const, group: 'form' as const, summary: '', guards: ['G3'] });
    it('漏登記的檔案與過期的項目都回報', () => {
      const diff = catalogDiff(['src/components/reui/ui/a.tsx', 'src/components/reui/ui/new.tsx'], [entry('src/components/reui/ui/a.tsx'), entry('src/components/reui/ui/old.tsx')]);
      expect(diff).toEqual({ missing: ['src/components/reui/ui/new.tsx'], stale: ['src/components/reui/ui/old.tsx'] });
    });
  });
});
