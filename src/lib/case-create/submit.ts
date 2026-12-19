import { creationBlockedNext, newCaseBody, type CreationBlockedNext } from '../property-case-entry';
import { PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '../ownership/gate';
import type { PropertyCaseKind } from '../types';

// 新版建立案件（租賃）的請求與選項（#946，ADR-0113 決議 4、ADR-0094 第 1 步）。
// 打既有的 POST /api/contracts：案件與第一份合約草稿在同一個動作建出（create-draft.ts），成功時導到新版文件頁。
// 所有檢查都在伺服端（物件已核對、組織種類、執業主體等）；這裡只送出，並把被擋下的原因與去處交給畫面。

export type SubmitNewCaseResult = { ok: true; href: string } | { ok: false; message: string; next?: CreationBlockedNext };

const NETWORK_FAILED = '網路連線失敗，請檢查連線後再試';
const FAILED = '建立失敗，請再試一次';

export async function submitNewCase(input: { propertyId: string; kind: PropertyCaseKind; requestId?: string }, fetcher: typeof fetch = fetch): Promise<SubmitNewCaseResult> {
  try {
    const response = await fetcher('/api/contracts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newCaseBody(input)),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string; data?: { id?: string } };
    if (response.ok) {
      return body.data?.id ? { ok: true, href: `/contracts/${encodeURIComponent(body.data.id)}` } : { ok: false, message: FAILED };
    }
    if (response.status === 404) return { ok: false, message: body.error ?? '找不到這件資產', next: { href: '/properties', label: '回到資產' } };
    if (response.status === 409) return { ok: false, message: body.error ?? FAILED, next: creationBlockedNext(body.code, input.propertyId, input.kind === 'master_lease' ? input.requestId : undefined) };
    return { ok: false, message: body.error ?? FAILED };
  } catch {
    return { ok: false, message: NETWORK_FAILED };
  }
}

/** `GET /api/properties?group=object` 的一筆，只取用到的欄位。 */
export interface PropertyGroupLite {
  id: string;
  address: string;
  verification_status: string;
  /** 分組底下的租賃單位（營運資料）。包租申請的涵蓋範圍用它對照。 */
  units?: { id: string }[];
}

export interface AssetChoice {
  id: string;
  title: string;
  /** 這件資產的租賃單位編號；沒有單位資料時只有資產編號本身。 */
  unitIds: string[];
  /** 建立前就知道會被擋下時的原因與去處；可以建立時是 null。 */
  blocked: { message: string; next: CreationBlockedNext } | null;
}

/** 案件列表的選資產：已核對的可選，未核對的照樣列出並寫明原因與去處（伺服端仍會再檢查一次）。 */
export function assetChoices(groups: readonly PropertyGroupLite[]): AssetChoice[] {
  return groups
    .map((g) => ({
      id: g.id,
      title: g.address,
      unitIds: g.units && g.units.length > 0 ? g.units.map((u) => u.id) : [g.id],
      blocked:
        g.verification_status === 'verified'
          ? null
          : { message: PROPERTY_NOT_VERIFIED_MESSAGE, next: creationBlockedNext(PROPERTY_NOT_VERIFIED_CODE, g.id) },
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
}
