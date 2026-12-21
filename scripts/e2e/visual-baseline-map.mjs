// 設計系統展示站截圖比對基準的檔名與位置（#1132）。e2e 的比對（e2e/helpers/visual-baseline.ts）、
// 更新腳本（update-visual-baseline.mjs）與守門測試共用，所以是 .mjs。
//
// 兩種檔：
// - 候選圖：每次 CI 執行都拍，1 倍（由 2 倍截圖縮小），放在 e2e/screenshots/design-system-baseline-<主題>-<頁名>.png，
//   由 CI 的 design-system-screenshots 產物上傳，不進版控。
// - 基準：進版控，位置由 playwright.config.ts 的 snapshotPathTemplate（'{testDir}/screenshots/{testFilePath}/{arg}{ext}'）決定。
// 基準只能取自 CI 的候選圖（Linux 字型），不得在開發機產生。

/** 主題對應的測試檔（e2e/flows 底下）。 */
export const THEMES = { reui: 'design-system-reui.e2e.ts', linear: 'design-system-showcase.e2e.ts' };

/** 每個主題要有基準的頁名。ReUI 版 17 頁，Linear 版 7 頁。 */
export const EXPECTED_BASELINES = {
  reui: ['overview', 'tokens-comfortable', 'tokens-compact', 'confirm-dialog', 'component-button', 'component-input', 'single', 'list', 'info', 'guided', 'composition-shell', 'composition-list', 'composition-receivables', 'composition-list-select', 'composition-list-loading', 'composition-list-error', 'composition-list-empty'],
  linear: ['overview', 'tokens', 'component-button', 'demo-single', 'demo-list', 'demo-info', 'demo-guided'],
};

export const CANDIDATE_PREFIX = 'design-system-baseline-';

/** Playwright 的快照名（{arg}{ext}）。 */
export const baselineFileName = (theme, name) => `${theme}-${name}.png`;

export const candidateFileName = (theme, name) => `${CANDIDATE_PREFIX}${theme}-${name}.png`;

/** 基準檔的位置，從 repo 根目錄算起。testFilePath 從 testDir（e2e）算起，所以含 flows/。 */
export const baselinePath = (theme, name) => `e2e/screenshots/flows/${THEMES[theme]}/${baselineFileName(theme, name)}`;

/** 候選圖檔名還原成主題與頁名；不是候選圖或主題未知回傳 null。 */
export function parseCandidate(fileName) {
  if (!fileName.startsWith(CANDIDATE_PREFIX) || !fileName.endsWith('.png')) return null;
  const rest = fileName.slice(CANDIDATE_PREFIX.length, -'.png'.length);
  for (const theme of Object.keys(THEMES)) {
    if (rest.startsWith(`${theme}-`) && rest.length > theme.length + 1) return { theme, name: rest.slice(theme.length + 1) };
  }
  return null;
}

/** @typedef {{ page: string, dest: string, content: Buffer }} Item */

/**
 * 更新基準的計畫。@param {Map<string, Buffer>} candidates @param {(path: string) => Buffer | null} readExisting
 * candidates 是「候選圖檔名 → 內容」，readExisting 讀基準檔（沒有回傳 null）。
 * add 是新的基準，change 是內容會變的基準（拒絕覆蓋時要列出來），same 沒有變，unknown 是看不懂的檔名。
 */
export function planBaselineUpdate(candidates, readExisting) {
  /** @type {{ add: Item[], change: Item[], same: Item[], unknown: string[] }} */
  const plan = { add: [], change: [], same: [], unknown: [] };
  for (const [fileName, content] of candidates) {
    const parsed = parseCandidate(fileName);
    if (!parsed || !EXPECTED_BASELINES[parsed.theme].includes(parsed.name)) {
      plan.unknown.push(fileName);
      continue;
    }
    const dest = baselinePath(parsed.theme, parsed.name);
    const item = { page: `${parsed.theme}/${parsed.name}`, dest, content };
    const existing = readExisting(dest);
    if (existing === null) plan.add.push(item);
    else if (Buffer.compare(existing, content) === 0) plan.same.push(item);
    else plan.change.push(item);
  }
  return plan;
}
