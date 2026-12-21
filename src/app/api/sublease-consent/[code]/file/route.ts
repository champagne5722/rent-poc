import type { NextRequest } from 'next/server';
import { getFileStore, parseObjectKey, sha256Hex } from '@/lib/file-store';
import { withTx } from '@/lib/pg/database';
import { isWellFormedDeliveryCode, locateConsentFile, recordConsentDownload } from '@/lib/sublease-consent-delivery/link';
import { invalidDeliveryLink, PUBLIC_HEADERS } from '@/lib/sublease-consent-delivery/route';
import { contentDisposition } from '@/lib/tenant/route';

type Ctx = { params: Promise<{ code: string }> };

// 承租人用連結下載附件二（#1053）。不需要登入。
// 先取檔案位置，在交易外讀檔並核對雜湊，都對了才在另一個交易算一次下載並寫稽核事件，提交之後才給檔案。
// 所以檔案讀不到時，不會留下「第一次下載」。算下載時連結剛好失效，也不給檔案。
// 檔案讀不到或雜湊不符時也回同一個 404，原因只寫在伺服器的 log。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedDeliveryCode(code)) return invalidDeliveryLink();
  const file = await withTx({ kind: 'control' }, (tx) => locateConsentFile(tx, code));
  if (!file) return invalidDeliveryLink();
  const bytes = await getFileStore('signed-document').read(parseObjectKey(file.objectKey));
  if (!bytes || sha256Hex(bytes) !== file.sha256) {
    console.error('[sublease-consent-delivery] 附件二讀不到或雜湊不符', { found: Boolean(bytes) });
    return invalidDeliveryLink();
  }
  if (!(await withTx({ kind: 'control' }, (tx) => recordConsentDownload(tx, code)))) return invalidDeliveryLink();
  return new Response(new Uint8Array(bytes), {
    headers: { ...PUBLIC_HEADERS, 'Content-Type': file.contentType, 'Content-Disposition': contentDisposition(file.fileName), 'X-Content-Type-Options': 'nosniff' },
  });
}
