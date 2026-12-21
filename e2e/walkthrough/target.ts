import type { Page } from '@playwright/test';
import { advanceContract, must } from '../helpers/business';

// 五種業務走查（#1278）的對象。步驟只寫一份（five-businesses.walk.ts），兩個對象的差異集中在這個檔案：
// - local：GitHub CI 上用 PR 當下的程式起站（PGlite、正式建置的伺服器），簽署走 mock（POST /api/mock/advance）。登入走 email 驗證碼，不需要任何密碼。
// - demo：示範站，簽署走點點簽沙盒，登入多一層第一層保護（Basic Auth）。見 target-demo.ts，這一輪只寫好，不執行。
// 走查對象由環境變數 WALK_TARGET 決定，預設 local。

export type WalkDocumentType = 'sublease_consent' | 'property_disclosure';

export interface WalkTarget {
  name: 'local' | 'demo';
  /** 簽完一份契約書：每位簽署人簽完，直到網站記為已完成。 */
  completeContract(page: Page, contractId: string): Promise<void>;
  /** 簽完案件的其他簽署文件（附件二、不動產說明書），回傳文件編號。 */
  completeDocument(page: Page, caseId: string, type: WalkDocumentType): Promise<string>;
}

interface CaseDocuments {
  data: { documents: Array<{ type: string; id: string | null; status: string | null }> };
}

const localTarget: WalkTarget = {
  name: 'local',
  async completeContract(page, contractId) {
    await advanceContract(page, contractId, 'completed');
  },
  // 每打一次 advance 簽一位簽署人，最後一位簽完時簽署模組自己送完成事件。簽到文件完成為止，不寫死人數。
  async completeDocument(page, caseId, type) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const detail = await must<CaseDocuments>(page, '讀案件文件', 'GET', `/api/cases/${caseId}`);
      const doc = detail.data.documents.find((d) => d.type === type);
      if (!doc?.id) throw new Error(`${type} 還沒有送簽，不能推進簽署`);
      if (doc.status === 'completed') return doc.id;
      await must(page, `推進 ${type} 簽署`, 'POST', `/api/cases/${caseId}/documents/${doc.id}/advance`, { data: { event: 'signed' } });
    }
    throw new Error(`${type} 簽了 6 次仍沒有完成`);
  },
};

export async function loadTarget(): Promise<WalkTarget> {
  if (process.env.WALK_TARGET === 'demo') return (await import('./target-demo')).demoTarget();
  return localTarget;
}
