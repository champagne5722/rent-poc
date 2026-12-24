import { describe, expect, it } from 'vitest';
import { unscopedAlertLocators } from './e2e-alert';
import { listFiles, readRepoFile } from './source-scan';

// e2e 不得在整頁上用不帶條件的 getByRole('alert')（#1222 回顧第 3 項、#1353）。
// Next 的路由宣告元素（next-route-announcer）也是 role=alert，換頁後才出現；整頁取 alert 會同時抓到它，嚴格模式下測試失敗（CI 在原型的操作測試失敗過）。
// 改法：加 .filter({ hasText: '…' }) 或 { name: '…' }，或先縮到某一區再取（section.getByRole('alert')）。

describe('e2e 不在整頁上取不帶條件的 alert', () => {
  it('e2e 底下沒有這種寫法', () => {
    const files = new Map(listFiles('e2e', (p) => p.endsWith('.ts')).map((f) => [f, readRepoFile(f)]));
    expect(unscopedAlertLocators(files), "改法：page.getByRole('alert').filter({ hasText: '失敗原因' })，或先縮到某一區再取").toEqual([]);
  });

  it('判斷：整頁取 alert 又沒有條件的抓到，有條件或縮到某一區的放過', () => {
    const files = new Map([
      ['fixture.ts', "test('a', async ({ page }) => {\n  await expect(page.getByRole('alert')).toBeVisible();\n});"],
      ['declared.ts', "let page: Page;\nconst operator = await context.newPage();\nawait expect(operator.getByRole(\"alert\")).toHaveText('x');\nconst n = page.getByRole('alert');"],
      ['filtered.ts', "test('b', async ({ page }) => {\n  await expect(page.getByRole('alert').filter({ hasText: '失敗' })).toBeVisible();\n  await expect(page.getByRole('alert', { name: '錯誤' })).toBeVisible();\n  await expect(page.getByRole('alert')\n    .filter({ hasText: /\\S/ })).toBeVisible();\n});"],
      ['scoped.ts', "test('c', async ({ page }) => {\n  const field = page.getByRole('group');\n  await expect(field.getByRole('alert')).toHaveCount(0);\n  await expect(section(page).getByRole('alert')).toHaveCount(0);\n  await expect(page.getByRole('button').locator('..').getByRole('alert')).toBeVisible();\n});"],
    ]);
    expect(unscopedAlertLocators(files)).toEqual(['fixture.ts:2', 'declared.ts:3', 'declared.ts:4']);
  });
});
