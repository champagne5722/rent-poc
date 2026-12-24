// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readRepoFile } from '@/lib/ui-structure/source-scan';

// 資產列表與資產詳情的「新增案件」入口（#1392 驗收條件 5）：兩個入口打開的是同一個 CreateCaseDialog，
// 它的欄位、選項、原因與能不能送出，都由 lib/case-create/dialog-state.ts 的 createCaseState 算出（規則只有一份）。
// 規則本身的行為在 dialog-state.test.ts（資產已知的入口也在那裡）。專案沒有瀏覽器環境的元件測試，對話框打開後的畫面由 e2e 驗，所以這裡檢查「入口接到同一份規則」的接線。

describe('資產頁的新增案件入口用同一份組合規則', () => {
  const dialog = readRepoFile('src/components/case-create/CreateCaseDialog.tsx');

  it('對話框的狀態來自 dialog-state.ts，資產已知時帶 fixedAsset，不自己組業務選項與送出條件', () => {
    expect(dialog).toContain("from '@/lib/case-create/dialog-state'");
    expect(dialog).toMatch(/createCaseState\(\{[^}]*fixedAsset: asset/);
    expect(dialog).not.toMatch(/businessOptions\(|mandateSources\(|masterLeaseSources\(/);
  });

  it('資產列表的列選單：對話框帶這一列的資產、案件種類與已有案件的租賃單位', () => {
    const src = readRepoFile('src/components/asset-list/AssetListNext.tsx');
    expect(src).toMatch(/<CreateCaseDialog[^>]*asset=\{creating \? \{ id: creating\.row\.id, title: creating\.row\.title \} : undefined\}/);
    expect(src).toContain('initialKind={creating?.kind}');
    expect(src).toContain('occupiedUnitIds={creating?.row.occupiedUnitIds}');
  });

  it('資產詳情的動作：對話框帶這件資產與入口指定的案件種類', () => {
    const src = readRepoFile('src/components/asset-detail/AssetDetailNext.tsx');
    expect(src).toContain('<CreateCaseDialog');
    expect(src).toContain('asset={{ id: detail.id, title: detail.title }}');
    expect(src).toContain('initialKind={creating.kind}');
  });
});
