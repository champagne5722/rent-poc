import type { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { parseMandatorContact } from '@/lib/mandator-contact-rules';
import { withTx } from '@/lib/pg/database';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { fillProxyContactLink, viewProxyContactLink } from '@/lib/proxy-requests/public';
import { badAnswer, invalidLink, PUBLIC_HEADERS } from '@/lib/proxy-requests/route-support';

type Ctx = { params: Promise<{ code: string }> };

// 補填屋主的戶籍地址、通訊地址與聯絡電話（MIL-265）。用在已確認、但缺這三項的委託管理申請：業者產生補填連結，屋主打開連結只填這三項，
// 不重新確認。補填連結與確認連結的網址相同（/proxy-confirm/<碼>），頁面先讀確認連結，讀不到再讀這一支。
// 不需要登入，不發 cookie，不建立 session。GET 沒有任何寫入。
// 無效的碼（格式錯誤、查無此碼、過期、已用過、申請已結束或合約已送出、不是委託管理申請）一律回同一個 404，與確認連結的 404 逐位元相同。
const MAX_BODY_CHARS = 4096;

export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const view = await withTx({ kind: 'control' }, (tx) => viewProxyContactLink(tx, code, new Date()));
  if (!view) return invalidLink();
  return jsonOk(
    {
      data: {
        kind: view.kind,
        kind_label: view.kind_label,
        practice: view.practice,
        owner_name: view.owner_name,
        property_address: view.property_address,
      },
    },
    { headers: PUBLIC_HEADERS },
  );
}

// 本文 { registeredAddress, mailingAddress, phone }，三個都必填，規則與確認時相同（mandator-contact-rules.ts）。
// 本文不正確回 400，與碼是否有效無關。成功回 200 { data: { outcome: 'filled' } }，連結立刻失效，再送回 404。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  let raw: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return badAnswer();
    raw = JSON.parse(text);
  } catch {
    return badAnswer();
  }
  const contact = parseMandatorContact(raw);
  if (!contact.ok) return badAnswer(contact.message);
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const filled = await withTx({ kind: 'control' }, (tx) => fillProxyContactLink(tx, code, contact.value, new Date()));
  if (!filled) return invalidLink();
  return jsonOk({ data: { outcome: 'filled' } }, { headers: PUBLIC_HEADERS });
}
