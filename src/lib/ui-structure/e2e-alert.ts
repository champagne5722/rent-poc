// e2e 不在整頁上取不帶條件的 alert（#1353）。檢查本體在 e2e-alert.guard.test.ts。
// 「整頁」指 Playwright 的 Page 物件：測試參數的 { page }、型別寫 Page 的變數、await ….newPage() 的變數。
// 「條件」指第二個參數（例如 { name }）或緊接的 .filter(…)。先縮到某一區再取（field.getByRole('alert')）不算整頁。

/** 這個檔裡指向 Page 物件的變數名稱。 */
function pageNames(source: string): Set<string> {
  const names = new Set<string>();
  if (/\(\s*\{[^}]*\bpage\b[^}]*\}\s*(?:,[^)]*)?\)\s*=>/.test(source)) names.add('page');
  for (const m of source.matchAll(/\b(\w+)\s*:\s*Page\b/g)) names.add(m[1]);
  for (const m of source.matchAll(/\b(\w+)\s*=\s*await\s+[\w.]+\.newPage\(\)/g)) names.add(m[1]);
  return names;
}

/** 回傳整頁取 alert 又沒有條件的位置，格式「檔案:行」。 */
export function unscopedAlertLocators(files: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [file, source] of files) {
    const pages = pageNames(source);
    for (const m of source.matchAll(/\b(\w+)\s*\.getByRole\(\s*(['"])alert\2\s*\)/g)) {
      const before = source.slice(0, m.index).trimEnd();
      // 前面接著 . 或 )：是某一區底下的定位，不是直接從 Page 取
      if (before.endsWith('.') || before.endsWith(')')) continue;
      if (!pages.has(m[1])) continue;
      const after = source.slice(m.index + m[0].length).trimStart();
      if (after.startsWith('.filter(')) continue;
      out.push(`${file}:${source.slice(0, m.index).split('\n').length}`);
    }
  }
  return out;
}
