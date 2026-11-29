import { NextRequest } from 'next/server';
import { Forbidden, forbiddenResponse } from '@/lib/authorize';
import { withCaseMemberTx, type CaseMemberTx } from '@/lib/case-store';
import { parseMandatorContact, readMandatorContact, writeMandatorContact } from '@/lib/case-store/mandator-contact';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk, readJson } from '@/lib/http';

// 委託人自己填自己的資料（MIL-212 資料段二，公告應記載事項第 15 點：戶籍地址、通訊地址、聯絡電話）。
// 只有委託管理案件的委託人（mandator）能呼叫。委託人是屋主組織的成員，寫的是業者組織的合約草稿，所以走 withCaseMemberTx。
//
// - GET：讀自己填的三個欄位，加上是否還能改。任何案件狀態都能讀。
// - PUT：寫三個欄位，body 是 `{ registeredAddress, mailingAddress, phone }`，三個都必填。只在案件與合約都是草稿時能寫。
//   合約已送出回 409 `not_draft`。別的欄位、別的合約、別的案件都寫不到：SQL 只更新案件目前合約的 `mandatorContact` 一個鍵。
// - 受託的業者（主辦組織）、承租人、其他關係、不是成員的人、別的組織的案件、不存在的案件，回應逐位元相同（404 案件不存在）。
// 業者在 PUT /api/contracts/[id] 存檔時不能改這三個欄位，送簽前這三欄沒填會被擋下（`mandator_contact_required`）。

async function inMandatorTx(
  caseId: string,
  action: 'management.fill_mandator_contact' | 'management.read_mandator_contact',
  handler: (tx: CaseMemberTx) => Promise<Response>,
): Promise<Response> {
  const rc = await requestContext();
  // 營運者脈絡不是案件成員
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await withCaseMemberTx(rc, { caseId, action }, handler);
  } catch (error) {
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inMandatorTx(caseId, 'management.read_mandator_contact', async (tx) => {
    const view = await readMandatorContact(tx);
    return view ? jsonOk({ data: view }) : caseNotFound();
  });
}

export async function PUT(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseMandatorContact(await readJson(request));
  // 格式錯誤的請求也要先過授權：不是委託人的人不該從 400 與 404 的差異得知案件存在
  return inMandatorTx(caseId, 'management.fill_mandator_contact', async (tx) => {
    if (!parsed.ok) return jsonError(400, parsed.message);
    const result = await writeMandatorContact(tx, parsed.value);
    if (!result.ok) return jsonError(409, '合約已送出，不能再修改', 'not_draft');
    const view = await readMandatorContact(tx);
    return jsonOk({ data: view });
  });
}
