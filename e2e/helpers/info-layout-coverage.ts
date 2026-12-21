// 已遷移的資訊頁由哪支測試量區塊主從（#1132）。守門測試 src/lib/ui-structure/info-layout.guard.test.ts 讀它：
// 路由登記表（src/lib/ui-structure/route-registry.mjs）裡 template 是 info 且 status 是 migrated 的路由，每一個都必須在這裡有一筆。
// 每一筆寫「哪支測試」與「那支測試的原始碼裡一定會出現的字串（marker，通常是路由）」。那支測試必須呼叫 infoLayoutProblems（e2e/helpers/info-layout.ts）。

export type InfoLayoutCoverage = Record<string, { spec: string; marker: string }>;

export const INFO_LAYOUT_COVERAGE: InfoLayoutCoverage = {
  '/desk/co-owner-consents/[id]': { spec: 'e2e/flows/design-system-info.e2e.ts', marker: '/desk/co-owner-consents/[id]' },
  '/settings/design-system/templates/info': { spec: 'e2e/flows/design-system-reui.e2e.ts', marker: 'templates/info' },
};

type RegistryEntry = { route: string; template: string; status: string };

/**
 * 回傳沒有接上量測的路由說明。readSpec 讀測試檔原始碼，檔案不存在回傳 null。
 * 條件：有登記；測試檔存在；原始碼有 marker；原始碼呼叫了 infoLayoutProblems(。
 */
export function uncoveredInfoRoutes(registry: readonly RegistryEntry[], coverage: InfoLayoutCoverage, readSpec: (path: string) => string | null): string[] {
  const out: string[] = [];
  for (const entry of registry) {
    if (entry.template !== 'info' || entry.status !== 'migrated') continue;
    const item = coverage[entry.route];
    if (!item) {
      out.push(`${entry.route}：沒有在 INFO_LAYOUT_COVERAGE 登記量測`);
      continue;
    }
    const source = readSpec(item.spec);
    if (source === null) out.push(`${entry.route}：登記的測試檔 ${item.spec} 不存在`);
    else if (!source.includes(item.marker)) out.push(`${entry.route}：${item.spec} 沒有出現 ${item.marker}`);
    else if (!/infoLayoutProblems\(/.test(source)) out.push(`${entry.route}：${item.spec} 沒有呼叫 infoLayoutProblems`);
  }
  return out;
}
