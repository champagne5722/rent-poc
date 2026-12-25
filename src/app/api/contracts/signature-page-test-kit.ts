import { NextRequest } from 'next/server';
import { expect } from 'vitest';
import { contractPreviewPageMap } from '@/lib/contracts/preview-pdf';
import type { Contract } from '@/lib/types';
import { GET as getContract, PUT as putContract } from './[id]/route';
import { deliverDraft } from './review-delivery-test-kit';

// route 測試用（#1492）：新範本（住宅租賃 v7、包租 v6、轉租 v5）線上送簽時，每個席位在簽署頁至少要有一個簽名框。
// 簽署頁在第幾頁跟著內容變，所以測試存完內容之後用這裡把框搬到簽署頁，和使用者在編輯器放框相同。
// 這個檔只給測試用，不在正式程式碼裡引用。

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const url = 'http://localhost/api/contracts/x';

/** 這份草稿目前的簽署頁（從 0 起），照草稿選的簽署方式算。 */
export async function signaturePageOf(id: string): Promise<number> {
  const { data } = (await (await getContract(new NextRequest(url), ctx(id))).json()) as { data: Contract };
  return (await contractPreviewPageMap(data, []))!.signaturePage;
}

/** 把草稿存著的簽名框全部搬到簽署頁，座標不動。回傳簽署頁（從 0 起）。 */
export async function moveBoxesToSignaturePage(id: string): Promise<number> {
  const { data } = (await (await getContract(new NextRequest(url), ctx(id))).json()) as { data: Contract };
  const page = await signaturePageOf(id);
  const res = await putContract(new NextRequest(url, { method: 'PUT', body: JSON.stringify({ signature_fields: data.signature_fields.map((f) => ({ ...f, page })) }) }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return page;
}

/** 線上送簽之前的最後一步：把存著的簽名框搬到簽署頁，再記錄交付日。內容改完之後才呼叫。 */
export async function readyToSend(id: string): Promise<void> {
  await moveBoxesToSignaturePage(id);
  await deliverDraft(id);
}
