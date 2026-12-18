import type { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { parseMandatorContact } from '@/lib/mandator-contact-rules';
import { withTx } from '@/lib/pg/database';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { fillProxyContactLink, viewProxyContactLink } from '@/lib/proxy-requests/public';
import { badAnswer, invalidLink, PUBLIC_HEADERS } from '@/lib/proxy-requests/route-support';
import { PROXY_CONTACT_NOTICE_STALE_MESSAGE, PROXY_NOTICE_VERSION, proxyConsentSentenceFor, proxyContactNoticeLinesFor } from '@/lib/proxy-requests/texts';
import { dbNow } from '@/lib/pg/clock';

type Ctx = { params: Promise<{ code: string }> };

// 補填屋主的戶籍地址、通訊地址與聯絡電話（MIL-265）。用在已確認、但缺這三項的委託管理申請：業者產生補填連結，屋主打開連結只填這三項，
// 不重新確認。補填連結與確認連結的網址相同（/proxy-confirm/<碼>），頁面先讀確認連結，讀不到再讀這一支。
// 屋主確認時同意的是代辦告知第二版，這三項是之後才蒐集的，所以補填時先顯示新增的目的、類別與利用的對象（第三版），屋主勾選同意句後才寫入。
// 資料庫記錄屋主讀過的告知版本與時間。
// 不需要登入，不發 cookie，不建立 session。GET 沒有任何寫入。
// 無效的碼（格式錯誤、查無此碼、過期、已用過、申請已結束或合約已送出、不是委託管理申請）一律回同一個 404，與確認連結的 404 逐位元相同。
const MAX_BODY_CHARS = 4096;

export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const view = await withTx({ kind: 'control' }, async (tx) => viewProxyContactLink(tx, code, await dbNow(tx)));
  if (!view) return invalidLink();
  return jsonOk(
    {
      data: {
        kind: view.kind,
        kind_label: view.kind_label,
        practice: view.practice,
        owner_name: view.owner_name,
        property_address: view.property_address,
        notice: { version: PROXY_NOTICE_VERSION, lines: proxyContactNoticeLinesFor(view.practice.name) },
        consent_sentence: proxyConsentSentenceFor(view.practice.name),
      },
    },
    { headers: PUBLIC_HEADERS },
  );
}

// 本文 { noticeVersion, registeredAddress, mailingAddress, phone }。noticeVersion 是屋主讀過的代辦告知版本，必須是現行版本。
// 三項都必填，規則與確認時相同（mandator-contact-rules.ts）。
// 本文不正確回 400，告知版本過期回 409（code：notice_stale），兩者都與碼是否有效無關。成功回 200 { data: { outcome: 'filled' } }，連結立刻失效，再送回 404。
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
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || typeof (raw as Record<string, unknown>).noticeVersion !== 'string') return badAnswer();
  if ((raw as Record<string, unknown>).noticeVersion !== PROXY_NOTICE_VERSION) return badAnswer(PROXY_CONTACT_NOTICE_STALE_MESSAGE, 'notice_stale');
  const contact = parseMandatorContact(raw);
  if (!contact.ok) return badAnswer(contact.message);
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const filled = await withTx({ kind: 'control' }, async (tx) => fillProxyContactLink(tx, code, contact.value, PROXY_NOTICE_VERSION, await dbNow(tx)));
  if (!filled) return invalidLink();
  return jsonOk({ data: { outcome: 'filled' } }, { headers: PUBLIC_HEADERS });
}
