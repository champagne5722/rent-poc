import { INQUIRY_NOTICE_VERSION } from '../../../inquiries/notice';
import { newUlid } from '../../../pg/ulid';
import { withTx } from '../../../pg/database';

// 詢問的寫入：前台用的定義者函式（org.submit_listing_inquiry），不寫通知（種子不寄信）。
export { parseViewingInput, setInquiryStatus, setInquiryViewing } from '../../../inquiries';

export async function submitListingInquiryForSeed(
  listingId: string,
  input: { name: string; phone: string; email: string; viewingNote: string; message: string },
  receivedAt: Date,
): Promise<string> {
  const id = newUlid();
  const rows = await withTx({ kind: 'control' }, async (tx) =>
    (
      await tx.query<{ inquiry_id: string; created: boolean }>('SELECT * FROM org.submit_listing_inquiry($1, $2, $3, $4, $5, $6, $7, $8, $9)', [
        id,
        listingId,
        input.name,
        input.phone,
        input.email,
        input.viewingNote,
        input.message,
        INQUIRY_NOTICE_VERSION,
        receivedAt,
      ])
    ).rows,
  );
  if (rows.length === 0) throw new Error('詢問送不進去：刊登不在公開清單');
  return rows[0].inquiry_id;
}
