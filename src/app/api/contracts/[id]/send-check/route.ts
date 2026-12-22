import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { getContract } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { checkContractSend, contractAsSent, loadSendFacts } from '@/lib/contracts/send-check';
import { jsonError, jsonOk } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';
import { dbNow } from '@/lib/pg/clock';
import { SIGNING_METHODS, type SigningMethod } from '@/lib/signing-module/provider';

// 送簽前檢查（#1116）：唯讀，回傳目前所有擋下送簽的原因，不在第一項就停。
// 判斷與送簽（POST /api/contracts/[id]/send）是同一份（lib/contracts/send-check.ts）：
// 這裡說可以送簽時送簽不會被這些條件擋下；這裡列出的原因，就是送簽會擋下的原因。
//
// 權限同送簽（contract.draft_send）：原因含簽署人與共有人的資料，只給能送簽的人。
// 查詢參數 method=online|paper 指定簽署方式；沒帶時用草稿選的簽署方式（#951）。
// 草稿還沒選時，有沒有帶都回 method: null，原因的第一項是 signing_method_required，其他只列兩種方式都有的（#1137）。
// 送簽前會重新帶入平台的欄位，內容有變時審閱期的交付日會被清空；檢查只在記憶體套用，不寫資料。
//
// 回應：200 { data: { sendable, method, reasons: [{ code, message, field?, seatRuleId?, coOwnerConsent? }], notices } }。
// 不是草稿也回 200，原因是 not_draft。

export async function GET(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const raw = request.nextUrl.searchParams.get('method');
  if (raw !== null && !(SIGNING_METHODS as readonly string[]).includes(raw)) return jsonError(400, '不支援的簽署方式', 'invalid_method');

  const read = await readInOrgTx(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const found = await getContract(tx, id);
    if (!found) return null;
    const contract = await contractAsSent(tx, found);
    return { facts: await loadSendFacts(tx, contract), now: await dbNow(tx) };
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  const { facts, now } = read.value;
  // 產 PDF 算附件頁頁碼、查執業人員登錄都在交易外（ADR-0012 決議 10）
  const check = await checkContractSend(facts, raw as SigningMethod | null, now);
  return jsonOk({ data: { sendable: check.sendable, method: check.method, reasons: check.reasons, notices: check.notices } });
}
