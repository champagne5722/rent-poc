import type { NextRequest } from 'next/server';
import { jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { isWellFormedConfirmationCode } from '@/lib/paper-signing/code';
import { viewConfirmation } from '@/lib/paper-signing/public';
import { invalidLink, PUBLIC_HEADERS } from '@/lib/paper-signing/route-support';
import {
  noticeParagraphsFor,
  PAPER_NOTICE_VERSION,
  PAPER_STATEMENT_TEXT,
  PAPER_STATEMENT_VERSION,
} from '@/lib/paper-signing/texts';

type Ctx = { params: Promise<{ code: string }> };

// 對方的確認頁資料（MIL-248）。不需要登入，也不看登入狀態：一律用 control 交易，登入的組織成員打開連結也看不到組織資料。
// 有效的連結回 200，內容只有確認需要的最少資料：業者名稱、文件名、雙方的法定稱謂與姓名、租賃標的地址、簽署日、
// 這個席位的稱謂、個資告知全文與版本、確認文字與版本。
// 其餘一律回同一個 404 與同一句固定訊息，標頭也相同：格式錯誤、查無此碼、已過期、已作廢、已有結果、任務已結束。
// 不得回傳：物件是否在平台、合約與物件的編號、別的對方的任何資料與確認狀態、組織編號、掃描檔的位置、連結的期限。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedConfirmationCode(code)) return invalidLink();
  const view = await withTx({ kind: 'control' }, (tx) => viewConfirmation(tx, code));
  if (!view) return invalidLink();
  return jsonOk(
    {
      data: {
        practice_name: view.practiceName,
        document_name: view.documentName,
        party_a: { title: view.partyATitle, name: view.partyAName },
        party_b: { title: view.partyBTitle, name: view.partyBName },
        property_address: view.propertyAddress,
        signed_on: view.signedOn,
        seat_title: view.seatTitle,
        notice: { version: PAPER_NOTICE_VERSION, paragraphs: noticeParagraphsFor(view.practiceName) },
        statement: { version: PAPER_STATEMENT_VERSION, text: PAPER_STATEMENT_TEXT },
      },
    },
    { headers: PUBLIC_HEADERS },
  );
}
