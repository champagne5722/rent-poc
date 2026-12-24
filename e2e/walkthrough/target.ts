import type { Page } from '@playwright/test';
import { advanceContract, must } from '../helpers/business';

// 五種業務走查（#1278）的對象。步驟只寫一份（five-businesses.walk.ts），兩個對象的差異集中在這個檔案：
// - local：GitHub CI 上用 PR 當下的程式起站（PGlite、正式建置的伺服器），簽署走 mock（POST /api/mock/advance）。登入走 email 驗證碼，不需要任何密碼。
// - demo：示範站，簽署走點點簽沙盒，登入多一層第一層保護（Basic Auth）。見 target-demo.ts。只有屋主自租由 .github/workflows/demo-walkthrough.yml 在 demo 分支執行。
// 走查對象由環境變數 WALK_TARGET 決定，預設 local。

export type WalkDocumentType = 'sublease_consent' | 'property_disclosure';

/** 附件二交付區每位收件人那一列預期的狀態標示與能做的動作（畫面文字見 src/lib/case-detail/consent-delivery.ts 與 src/lib/sign-link/copy-consent-link.ts）。 */
export interface ConsentDeliveryExpect {
  /** 狀態標示（Badge）的文字。 */
  status: string;
  /** 按鈕的名稱（aria-label 以此開頭）。 */
  action: string;
}

export interface WalkTarget {
  name: 'local' | 'demo';
  /** 簽署步驟在摘要「用 API 代替」清單的說明。 */
  signingGap: string;
  /** 轉租送簽後，每位承租人那一列預期的狀態與動作。本機不寄信；示範站的信由點點簽沙盒外的郵件服務寄出。 */
  consentDelivery: ConsentDeliveryExpect;
  /** 簽完一份契約書：每位簽署人簽完，直到網站記為已完成。 */
  completeContract(page: Page, contractId: string): Promise<void>;
  /** 簽完案件的其他簽署文件（附件二、不動產說明書），回傳文件編號。 */
  completeDocument(page: Page, caseId: string, type: WalkDocumentType): Promise<string>;
  /** 只有示範站：摘要與錯誤訊息要遮掉的值（第一層保護的密碼與標頭）。 */
  secrets?: string[];
  /** 只有示範站：在文件頁按「取得〈姓名〉的簽署連結」取得連結，到點點簽沙盒替那一位簽，直到網站收到完成通知。回傳簽了幾位。note 記畫面的回饋。 */
  signContractOnScreen?(page: Page, contractId: string, note: (step: string, text: string) => void): Promise<number>;
  /** 只有示範站：當下的網站版本（commit 前 9 碼），每一步記一次。 */
  version?(): Promise<string>;
}

interface CaseDocuments {
  data: { documents: Array<{ type: string; id: string | null; status: string | null }> };
}

const localTarget: WalkTarget = {
  name: 'local',
  signingGap: '模擬簽署（POST /api/mock/advance）',
  // 本機的郵件走 log adapter，平台不寄信：預期是「沒有寄出」，能做的是取得下載連結自行轉交
  consentDelivery: { status: '沒有寄出', action: '取得下載連結' },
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
