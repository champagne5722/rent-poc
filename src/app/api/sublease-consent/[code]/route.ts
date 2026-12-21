import type { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { isWellFormedDeliveryCode, viewConsentLink } from '@/lib/sublease-consent-delivery/link';
import { invalidDeliveryLink, PUBLIC_HEADERS } from '@/lib/sublease-consent-delivery/route';

type Ctx = { params: Promise<{ code: string }> };

// 附件二的合約交付連結頁資料（#1053，ADR-0100）。不需要登入，也不看登入狀態：一律用 control 交易。
// 有效的連結只回業者名稱與租賃標的地址。其餘一律回同一個 404：格式錯誤、查無、過期、已作廢、已達下載上限。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedDeliveryCode(code)) return invalidDeliveryLink();
  const view = await withTx({ kind: 'control' }, (tx) => viewConsentLink(tx, code));
  if (!view) return invalidDeliveryLink();
  return jsonOk({ data: { practice_name: view.practiceName, property_address: view.propertyAddress } }, { headers: PUBLIC_HEADERS });
}
