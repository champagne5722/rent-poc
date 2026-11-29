import type { NextRequest } from 'next/server';
import { getFileStore, sha256Hex } from '@/lib/file-store';
import { parseObjectKey } from '@/lib/file-store/object-key';
import { withTx } from '@/lib/pg/database';
import { isWellFormedConfirmationCode } from '@/lib/paper-signing/code';
import { readScanLocation } from '@/lib/paper-signing/public';
import { invalidLink, PUBLIC_HEADERS } from '@/lib/paper-signing/route-support';
import { PAPER_SCAN_CONTENT_TYPE } from '@/lib/paper-signing/scan-key';

type Ctx = { params: Promise<{ code: string }> };

// 對方讀紙本契約的掃描檔（MIL-248）。不需要登入。
// 有效的連結：資料庫函式在同交易寫稽核事件 vault.read（每次讀取各一筆，行為者是系統，payload 只放 ID），提交之後才讀檔。
// 無效的連結（含已作廢、已有結果、已過期、任務已結束）回與其他公開 route 相同的 404，不寫稽核事件。
// 檔案讀不到或雜湊不符時也回同一個 404，原因只寫在伺服器的 log，不讓外部分辨。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedConfirmationCode(code)) return invalidLink();
  const location = await withTx({ kind: 'control' }, (tx) => readScanLocation(tx, code));
  if (!location) return invalidLink();

  const bytes = await getFileStore('signed-document').read(parseObjectKey(location.objectKey));
  if (!bytes || sha256Hex(bytes) !== location.sha256) {
    console.error('[paper-signing] 掃描檔讀不到或雜湊不符', { found: Boolean(bytes) });
    return invalidLink();
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...PUBLIC_HEADERS,
      'Content-Type': PAPER_SCAN_CONTENT_TYPE,
      'Content-Disposition': 'inline; filename="contract-scan.pdf"',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
