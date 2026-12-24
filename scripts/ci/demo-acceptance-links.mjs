// 列表取詳情連結（#1392）。
/** 列表的列（舊列表或表格列）：有連結直接取；否則點列開摘要，取「開啟完整頁」的連結。 */
export async function collectDetailLinks(page, listPath, accept, limit, origin) {
  await page.goto(listPath);
  // 兩種列表：舊的是 [data-list-row]；新的是官方表格，列有連結（表頭那一列沒有連結，不算）
  const legacyRows = page.locator('[data-list-row]');
  const tableRows = page.getByRole('row').filter({ has: page.getByRole('link') });
  await legacyRows.or(tableRows).first().waitFor({ timeout: 20_000 });
  const rows = (await legacyRows.count()) > 0 ? legacyRows : tableRows;
  const total = Math.min(await rows.count(), limit * 2);
  const links = [];
  for (let i = 0; i < total && links.length < limit; i++) {
    const row = rows.nth(i);
    let href = (await row.locator('a[href]').count()) > 0 ? await row.locator('a[href]').first().getAttribute('href') : null;
    if (!href) {
      await row.locator('button').first().click();
      const open = page.getByRole('link', { name: '開啟完整頁' });
      try {
        await open.waitFor({ timeout: 3_000 });
        href = await open.getAttribute('href');
      } catch {
        href = null; // 還沒成立的登錄申請沒有詳情頁
      }
      await page.keyboard.press('Escape');
    }
    if (href && accept(new URL(href, origin).pathname) && !links.includes(href)) links.push(href);
  }
  if (links.length === 0) throw new Error(`${listPath} 沒有可開啟詳情的列`);
  return links;
}
