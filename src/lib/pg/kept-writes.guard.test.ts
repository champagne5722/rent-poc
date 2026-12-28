import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// 守門測試（#1720）：被拒絕的請求仍然留下寫入的地方，必須在這裡登記。
//
// 規則是「回應 400 以上就回滾」。例外只有兩種標記：
//   keepWrites(response, 理由)        交易內回傳 4xx，交易仍然提交（tx-refusal.ts）
//   keepTxWrites(理由, 表)            這個交易寫的這幾張表不算在被拒絕的操作裡（with-tx.ts）
// 這個測試掃 src 找出全部的標記，和下面的清單逐一比對。新增一處標記時這裡失敗，
// 必須在清單加一列並寫明為什麼那裡的寫入要留下：審查的人看這一份就知道全部的例外。
// 拿掉標記時也要從清單刪掉。

const ROOT = path.resolve(__dirname, '../../..');
const SRC = path.join(ROOT, 'src');

/** 檔案對「幾處標記、為什麼」。路徑相對於 repo 根目錄。 */
const KEPT: Record<string, { count: number; why: string }> = {
  'src/lib/auth/login-flow.ts': {
    count: 3,
    why: '登入驗證碼：先存下來才能寄信、寄信失敗時作廢、驗證碼錯誤的次數（防暴力嘗試）。三處都只寫 control.login_otps',
  },
  'src/lib/front-usage/record.ts': {
    count: 1,
    why: '匿名使用紀錄：發布被擋下的原因代碼本身就是要記的事件（#824）。只寫 control.front_usage_events',
  },
  'src/lib/practitioners/applicant.ts': {
    count: 1,
    why: '專任阻擋的稽核事件（P0-05 AC6）：被擋下時只留這一筆，登錄本身不寫。只放行稽核事件的表',
  },
  'src/lib/contracts/send.ts': {
    count: 1,
    why: '送簽前重新帶入平台的欄位：把草稿對齊登錄的現況，被擋下時也要留下，使用者才看得到新內容並重新交付。只放行合約與它的版本列',
  },
  'src/lib/case-documents/sublease-consent.ts': {
    count: 1,
    why: '單獨重送附件二的草稿：簽署標的就是這份文件，必須先存在；送簽沒有成立時留著沿用，不動已簽完的文件',
  },
  'src/lib/audit/file-read.ts': {
    count: 1,
    why: '開啟原檔的稽核事件：在讀檔之前寫入，檔案遺失或內容不符而回 404、409 時仍然留下。一個函式，由每個「先寫讀檔稽核、再回檔案位置」的地方呼叫，只放行稽核事件的表',
  },
  'src/lib/paper-signing/public.ts': {
    count: 2,
    why: '紙本簽署的對方：確認或否認是已經發生的事實，送事件失敗回 500 時留下（再按一次補送）；讀掃描檔時記下讀過，和讀檔的稽核事件一起留下',
  },
  'src/lib/repairs/export.ts': {
    count: 1,
    why: '修繕紀錄匯出的準備與結果稽核：寄信全部失敗回 502 時留下，防重複靠它判斷能不能重試。一個函式，兩處呼叫，只放行稽核事件的表',
  },
  'src/lib/signing-module/outbox.ts': {
    count: 1,
    why: '簽署模組的 outbox：對外呼叫的嘗試紀錄（失敗原因、次數、暫時佔用的放開）。一個函式，由每個寫 outbox 的函式呼叫',
  },
  'src/lib/signing-module/sign-task-store.ts': {
    count: 1,
    why: '平台要撤回的服務商任務編號（#1639）：送簽沒有成立時記下來。只寫 control.sign_task_reclaims',
  },
};

/** 標記本身的定義與它們的測試，不算使用。 */
const DEFINITIONS = new Set(['src/lib/pg/tx-refusal.ts', 'src/lib/pg/with-tx.ts']);
const MARK = /\b(?:keepWrites|keepTxWrites)\(/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || /(?:-contract|-suite|test-kit)\.ts$/.test(entry.name)) return [];
    return [full];
  });
}

describe('保留寫入的標記都有登記（#1720）', () => {
  const found: Record<string, number> = {};
  for (const file of sourceFiles(SRC)) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    if (DEFINITIONS.has(relative)) continue;
    const count = readFileSync(file, 'utf8').match(MARK)?.length ?? 0;
    if (count > 0) found[relative] = count;
  }

  it('程式裡的標記和清單逐一相同：新增或拿掉標記時，必須同步改清單並寫明理由', () => {
    expect(found).toEqual(Object.fromEntries(Object.entries(KEPT).map(([file, entry]) => [file, entry.count])));
  });

  it('每一列都有理由', () => {
    for (const [file, entry] of Object.entries(KEPT)) expect(entry.why.trim().length, file).toBeGreaterThan(10);
  });
});
