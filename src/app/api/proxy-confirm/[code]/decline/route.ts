import type { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { declineProxyLink } from '@/lib/proxy-requests/public';
import { invalidLink, PUBLIC_HEADERS } from '@/lib/proxy-requests/route-support';
import { dbNow } from '@/lib/pg/clock';

type Ctx = { params: Promise<{ code: string }> };

// 屋主否認（MIL-258）。不需要登入，不發 cookie。請求本文不使用。
// 連結立刻無效，寫稽核事件（平台的鏈），不建立任何屋主的資料。申請之後照既有的失效流程處理：
// 到連結失效時間，代填資料與謄本由 registry.expire_mandate_requests 清掉。
// 業者讀到的階段與待屋主確認相同，不透露否認。
// 無效的碼（含已否認、已確認）回同一個 404，所以重複否認也回 404。
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const declined = await withTx({ kind: 'control' }, async (tx) => declineProxyLink(tx, code, await dbNow(tx)));
  if (!declined) return invalidLink();
  return jsonOk({ data: { outcome: 'declined' } }, { headers: PUBLIC_HEADERS });
}
