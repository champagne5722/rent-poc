import type { FileStore } from '../file-store';
import { sha256Hex } from '../file-store';
import { parseObjectKey } from '../file-store/object-key';
import type { OrgContext, OrgTx, ControlTx } from '../pg/with-tx';

// 紙本服務商的 readScan（MIL-247 留的佔位，MIL-248 接上）。簽署模組補抓已簽的 PDF 時，
// 紙本服務商用它讀回業者上傳的掃描檔，簽署模組再把它存成任務的已簽 PDF。
// 輸入只有簽署任務編號：先用 control.sign_task_routes 查出組織，再在組織交易內讀 org.paper_signings。
// 找不到紀錄、檔案不在 FileStore 或雜湊與紀錄不符，都回 null（紙本服務商據此回報「找不到掃描檔」）。

export interface PaperScanReaderDeps {
  files: Pick<FileStore, 'read'>;
  inControl: <T>(fn: (tx: ControlTx) => Promise<T>) => Promise<T>;
  inOrg: <T>(ctx: OrgContext, fn: (tx: OrgTx) => Promise<T>) => Promise<T>;
}

export function createPaperScanReader({ files, inControl, inOrg }: PaperScanReaderDeps) {
  return async function readScan(taskRef: string): Promise<Uint8Array | null> {
    const route = await inControl(async (tx) => {
      const { rows } = await tx.query<{ org_id: string }>(
        `SELECT org_id FROM control.sign_task_routes WHERE provider = 'paper' AND provider_task_ref = $1`,
        [taskRef],
      );
      return rows[0] ?? null;
    });
    if (!route) return null;
    const scan = await inOrg({ kind: 'org', orgId: route.org_id, system: true }, async (tx) => {
      const { rows } = await tx.query<{ scan_key: string; scan_sha256: string }>(
        `SELECT ps.scan_key, ps.scan_sha256
           FROM org.paper_signings ps
           JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
          WHERE t.provider = 'paper' AND t.provider_task_ref = $1`,
        [taskRef],
      );
      return rows[0] ?? null;
    });
    if (!scan) return null;
    const bytes = await files.read(parseObjectKey(scan.scan_key));
    if (!bytes) return null;
    if (sha256Hex(bytes) !== scan.scan_sha256) {
      console.error('[paper-signing] 掃描檔的雜湊與紀錄不符，不回傳檔案');
      return null;
    }
    return bytes;
  };
}
