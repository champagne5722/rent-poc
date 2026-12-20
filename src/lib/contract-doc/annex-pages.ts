import type { MandateItem } from '../mandate-schedule';
import type { PdfPageMap } from '../pdf-layout';
import { statusAnnexPageMap } from '../status-annex/server';
import type { Contract } from '../types';

// 草稿的現況確認附件頁頁碼（#951）。送簽前缺項要檢查附件頁有沒有簽名框，頁碼要產出 PDF 才知道，
// 所以只在需要時算：草稿、線上簽署（紙本不放簽名框）、而且這份合約必附現況確認附件（statusAnnexPageMap 判斷）。
// 其他合約不產 PDF。產出失敗（欄位壞掉等）時回 null：不讓文件頁壞掉，送簽 API 在送出時仍會檢查。
// 只有伺服器端能引用（PDF 產出用 fs 與 pdf-lib）。

export async function draftStatusAnnexPages(contract: Contract, mandateItems: readonly MandateItem[] | null): Promise<Pick<PdfPageMap, 'statusAnnexPage'> | null> {
  if (contract.status !== 'draft' || contract.signing_method === 'paper') return null;
  try {
    return (await statusAnnexPageMap(contract, mandateItems ?? undefined)) ?? null;
  } catch {
    return null;
  }
}
