import { NextRequest } from 'next/server';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { parseVoidReason } from '@/lib/contracts/void-reason';
import { contractSubject, signing, signingErrorResponse } from '@/lib/signing-module';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';

// 撤回簽署中的合約（PoC 的「修約」機制：撤回 → 複製為新草稿重送）。
// 撤回不可逆，所以請求必須帶撤回原因（去除前後空白後 1 到 200 字，#943），原因與狀態變更同一個交易寫進合約歷程。
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 先過權限，再進簽署模組（它在交易外呼叫簽署服務商）
  const denied = await authorizeOnly('contract.void', { type: 'contract', id }, { ignoreCaseState: true });
  if (denied) return denied;
  const body = (await readJson(request)) as { reason?: unknown } | null | undefined;
  const parsed = parseVoidReason(body?.reason);
  if (!parsed.ok) return jsonError(400, parsed.message);
  try {
    await signing.voidTask(contractSubject(id), { reason: parsed.reason });
    return jsonOk({ data: { id } });
  } catch (e) {
    return signingErrorResponse(e, '撤回失敗');
  }
}
