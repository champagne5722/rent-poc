import { newUlid } from '../pg/ulid';
import { CONTRACT_FILE_LABELS } from '../types';
import type { SigningProvider } from './provider';

// 紙本簽署的服務商（MIL-207、MIL-247）。雙方在紙本簽章，業者上傳掃描檔，對方在確認連結確認。
// 它不呼叫任何外部服務，只讓簽署模組用同一套任務、進度、事件與下游處理紙本。
// 確認或否認的事件不走 webhook：由平台的程式呼叫簽署模組的 ingestDirectEvent。

const UNSUPPORTED = {
  signLink: '紙本簽署沒有簽署連結，請把確認連結交給對方',
  resend: '紙本簽署不寄信，請把確認連結交給對方',
  simulate: '紙本簽署不能模擬事件，請由對方開啟確認連結確認',
  files: { audit_trail: `紙本簽署沒有${CONTRACT_FILE_LABELS.audit_trail}` },
};

const MISSING_SCAN = '找不到紙本簽署的掃描檔';

export interface PaperProviderOptions {
  // 讀回業者上傳的掃描檔（已簽的 PDF）。找不到時回 null。
  // 簽署模組補抓已簽的 PDF 時會呼叫 downloadFile 重新取得檔案。讀回原檔，已保存的紀錄才不會被改成失敗。
  // 這個函式只會收到簽署模組在該組織脈絡下查到的任務編號。
  readScan(taskRef: string): Promise<Uint8Array | null>;
}

export function createPaperProvider({ readScan }: PaperProviderOptions): SigningProvider {
  return {
    id: 'paper',
    mode: 'live',
    // 紙本沒有簽署服務商，不送驗證
    sendsVerification: false,
    unsupported: UNSUPPORTED,
    // 只有對方確認（全員確認才算完成）與對方否認（任何一位否認就是拒簽）
    directEvents: ['completed', 'declined'],
    // 沒有外部任務，任務編號是新的 ULID。送簽時的 PDF 由呼叫端另存，這裡不保存。
    createTask: async () => ({ taskRef: newUlid() }),
    getSignLink: async () => {
      throw new Error(UNSUPPORTED.signLink);
    },
    resend: async () => {
      throw new Error(UNSUPPORTED.resend);
    },
    // 紙本沒有外部任務可撤回。簽署模組走同一條撤回路徑，狀態與下游照常處理
    voidTask: async () => {},
    downloadFile: async (taskRef, kind) => {
      if (kind === 'audit_trail') throw new Error(UNSUPPORTED.files.audit_trail);
      const scan = await readScan(taskRef);
      if (!scan || scan.length === 0) throw new Error(MISSING_SCAN);
      return scan;
    },
    // 紙本沒有 webhook。打到 webhook 路徑的內容一律忽略
    parseWebhook: () => ({ kind: 'ignored' }),
  };
}
