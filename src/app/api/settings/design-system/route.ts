import { BRAND_MESSAGE, brandPasses, checkBrand, failureLines, parseHex } from '@/lib/design-system/brand';
import { inPlatformTx, readBrandOverrideAnyContext, type OperatorContext } from '@/lib/design-system/load';
import { writeBrandOverride } from '@/lib/design-system/store';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { Unauthenticated, type RequestContext } from '@/lib/request-context';

// 後台的品牌色（#1132）。只有平台營運者能讀寫：沒登入 401，其他身分 403。
// GET 回目前的覆寫值與預設值；PUT 存一個新的品牌色；DELETE 還原成預設。
// 寫入的三道檢查：這裡驗格式（只收 #rrggbb）與對比，資料庫函式再驗營運者身分與格式，並寫稽核事件。

async function operator(): Promise<{ ok: true; rc: OperatorContext } | { ok: false; response: Response }> {
  let rc: RequestContext;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return { ok: false, response: jsonError(401, error.message) };
    throw error;
  }
  if (rc.kind !== 'operator') return { ok: false, response: jsonError(403, '只有平台營運者能調整設計系統') };
  return { ok: true, rc };
}

export async function GET(): Promise<Response> {
  const who = await operator();
  if (!who.ok) return who.response;
  // 只讀不開營運者交易，不在稽核鏈留下存取事件；寫入才開（同一個交易寫 platform_theme.update）
  const override = await readBrandOverrideAnyContext();
  return jsonOk({ data: { brand: override, defaultBrand: defaultBrandOf(loadThemeVars()) } });
}

export async function PUT(request: Request): Promise<Response> {
  const who = await operator();
  if (!who.ok) return who.response;
  const body = await readJson(request);
  const brand = parseHex((body as { brand?: unknown } | null | undefined)?.brand);
  if (!brand) return jsonError(400, BRAND_MESSAGE.invalidColor, 'invalid_color');

  const checks = checkBrand(brand, brandSurfacesOf(loadThemeVars()));
  if (!brandPasses(checks)) {
    return jsonError(422, `${BRAND_MESSAGE.lowContrast}。${failureLines(checks).join('。')}。`, 'low_contrast');
  }

  const { changed } = await inPlatformTx(who.rc, (tx) => writeBrandOverride(tx, brand));
  return jsonOk({ data: { brand, changed } });
}

export async function DELETE(): Promise<Response> {
  const who = await operator();
  if (!who.ok) return who.response;
  const { changed } = await inPlatformTx(who.rc, (tx) => writeBrandOverride(tx, null));
  return jsonOk({ data: { brand: null, changed } });
}
