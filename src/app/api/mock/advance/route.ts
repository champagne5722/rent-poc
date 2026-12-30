import { NextRequest } from 'next/server';
import { contractNotFound } from '@/lib/contracts/route';
import { isUlid } from '@/lib/pg/ulid';
import { contractSubject, signing, signingErrorResponse } from '@/lib/signing-module';
import { jsonOk } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';

// 僅 mock 模式可用：模擬點點簽 webhook 推進狀態（與真 webhook 走同一套轉移邏輯）。
// live 模式的 403 由簽署模組回覆，所以 body 解析失敗時，這裡不回錯誤。
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) ?? {};
  const contractId = body.contract_id;
  if (!isUlid(contractId)) return contractNotFound();
  const denied = await authorizeOnly('contract.simulate_signing', { type: 'contract', id: contractId }, { ignoreCaseState: true });
  if (denied) return denied;
  try {
    const subject = contractSubject(contractId);
    // 模擬「全部完成」時，還沒簽的人先逐一簽完，和服務商送事件的順序相同：每一位都留下自己的簽署事件，才有簽約日（#1793）
    const pending = body.event === 'completed' ? ((await signing.getProgress(subject))?.signers ?? []).filter((s) => s.status === 'pending') : [];
    for (let i = 0; i < pending.length; i++) await signing.simulateEvent(subject, 'signed');
    const { status } = await signing.simulateEvent(subject, body.event, body.reason);
    return jsonOk({ data: { id: contractId, status } });
  } catch (e) {
    return signingErrorResponse(e, '模擬簽署事件失敗');
  }
}
