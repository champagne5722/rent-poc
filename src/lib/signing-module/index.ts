import path from 'path';
import type { CaseDocumentType } from '../case-documents/repository';
import { createCaseDocumentSubscriber } from '../case-documents/subscriber';
import { createCoOwnerConsentSubscriber } from '../co-owner-consent/signing-subscriber';
import { createContractSubscriber } from '../contract-signing';
import { createCertificateSubscriber } from '../inspection-certificates/subscriber';
import { DATA_DIR } from '../db';
import { getFileStore } from '../file-store';
import { dottedsignEnvironment, dsClientSecret, dsFetch, isMockMode, verifySignersEnabled } from '../dottedsign';
import { createPaperScanReader } from '../paper-signing/scan-reader';
import { withTx } from '../pg/database';
import type { ContractFileKind } from '../types';
import { createDottedSignProvider } from './dottedsign-adapter';
import { createMockProvider } from './mock-adapter';
import { createPaperProvider } from './paper-adapter';
import { createSigningModule, signingErrorResponse } from './module';
import type { SigningSubject } from './provider';
import { signerVerificationFromEnv } from './verification';

// 已簽 PDF、簽署紀錄檔 與紙本掃描檔。本機是 data/files/signed-document/，demo 是 Cloud Storage（FILE_STORE=gcs）
const signedDocuments = getFileStore('signed-document');

// route handler 的入口。依環境變數選 adapter。
export const signing = createSigningModule({
  provider: isMockMode()
    ? createMockProvider({
        // Cloud Run 一定會注入 K_SERVICE
        rejectWebhookEvents: Boolean(process.env.K_SERVICE),
        // 送簽時的 PDF 要撐過開發伺服器重新啟動，下載已簽 PDF 時才取得回來。只有 mock 用，已簽 PDF 本身在 FileStore
        storeDir: path.join(DATA_DIR, 'mock-signing'),
      })
    : createDottedSignProvider({
        request: dsFetch,
        clientSecret: dsClientSecret(),
        verifySigners: verifySignersEnabled(),
        environment: dottedsignEnvironment(),
      }),
  // 紙本簽署（MIL-207）。送簽時用 method: 'paper' 指定，沒有指定的呼叫端不受影響。
  // readScan 讀回業者上傳的掃描檔（MIL-248，物件鍵的規則在 paper-signing/scan-key.ts，上傳在 MIL-249）。
  // 紙本任務還沒有紙本簽署登記時讀不到，補抓已簽的 PDF 會失敗並回報原因。
  otherProviders: [
    createPaperProvider({
      readScan: createPaperScanReader({
        files: signedDocuments,
        inControl: (fn) => withTx({ kind: 'control' }, fn),
        inOrg: (ctx, fn) => withTx(ctx, fn),
      }),
    }),
  ],
  // 一種簽署標的一個訂閱者。沒註冊的種類，模組回 404「不支援的簽署標的」。
  // 點交證明的訂閱者在 MIL-138 段二加入。押金結算單、退還證明的訂閱者在 E 線 MIL-137、139 完成後加在這裡
  // （deposit_settlement、deposit_refund_certificate）。
  // 共有人同意書（co_owner_consent）先登記空的訂閱者，實際行為由 #545 實作（#536）。
  subscribers: {
    contract: createContractSubscriber(),
    handover_certificate: createCertificateSubscriber(),
    co_owner_consent: createCoOwnerConsentSubscriber(),
    sublease_consent: createCaseDocumentSubscriber('sublease_consent'),
    property_disclosure: createCaseDocumentSubscriber('property_disclosure'),
  },
  files: signedDocuments,
  // 簽署人驗證設定（ADR-0098）：環境變數 SIGNER_VERIFICATION，預設空清單。寫錯時啟動失敗，不退回不驗證。
  signerVerification: signerVerificationFromEnv(),
});

export function contractSubject(id: string): SigningSubject {
  return { type: 'contract', id };
}

export function documentSubject(type: CaseDocumentType, id: string): SigningSubject {
  return { type, id };
}

export function certificateSubject(id: string): SigningSubject {
  return { type: 'handover_certificate', id };
}

// 下載端點共用：拒絕時回模組給的狀態碼與訊息，成功時回檔案本體與下載檔名
export async function signedFileResponse(subject: SigningSubject, kind: ContractFileKind): Promise<Response> {
  try {
    const file = await signing.downloadFile(subject, kind);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `attachment; filename="${file.fileName}"`,
      },
    });
  } catch (e) {
    return signingErrorResponse(e, '取得文件失敗');
  }
}

export { signingErrorResponse } from './module';
export { signingSubjectKey } from './sign-task-store';
