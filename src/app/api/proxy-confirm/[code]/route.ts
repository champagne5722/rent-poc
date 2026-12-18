import type { NextRequest } from 'next/server';
import { currentNotice, NOTICE_CATALOG } from '@/lib/consent';
import { jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { isWellFormedProxyCode } from '@/lib/proxy-requests/code';
import { viewProxyLink } from '@/lib/proxy-requests/public';
import { invalidLink, PRINCIPAL_NOTICE_TYPE, PUBLIC_HEADERS, TRANSCRIPT_NOTICE_TYPE } from '@/lib/proxy-requests/route-support';
import {
  PROXY_NOTICE_VERSION,
  PROXY_STATEMENT_VERSION,
  proxyConsentSentenceFor,
  proxyNoticeParagraphsFor,
  proxyStatementSentencesFor,
} from '@/lib/proxy-requests/texts';
import { dbNow } from '@/lib/pg/clock';

type Ctx = { params: Promise<{ code: string }> };

/** 既有告知的現行版本，全文原樣回傳（記錄的同意存這段文字的雜湊，顯示的必須是同一段）。 */
function standardNotice(type: typeof TRANSCRIPT_NOTICE_TYPE | typeof PRINCIPAL_NOTICE_TYPE) {
  const notice = currentNotice(NOTICE_CATALOG, type);
  return { version: notice.version, title: notice.title, text: notice.text };
}

// 代辦申請的確認頁資料（MIL-258）。不需要登入，也不看登入狀態：一律用 control 交易，登入的組織成員打開連結也看不到組織資料。
// 不發 cookie，不建立 session。這個 route 沒有任何寫入，所以屋主有沒有開過連結，業者看不出來。
// 有效的連結回 200，內容只有確認需要的最少資料，鍵的集合固定：申請的種類、業者名稱與統一編號、業者代填的屋主姓名、
// 業者代填的物件地址與建號、代辦告知全文與版本、謄本個資告知與申請送出者資料告知（既有告知的現行版本，全文原樣）、
// 確認文字與版本（含獨立的同意句）。
// 其餘一律回同一個 404 與同一句固定訊息，標頭也相同：格式錯誤、查無此碼、已過期、已作廢、已確認、已否認、碼屬於一般申請。
// 不得回傳：物件是否在平台、任何核對的狀態、別人的申請、組織與代辦帳號的編號、連結的期限、謄本。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  if (!isWellFormedProxyCode(code)) return invalidLink();
  const view = await withTx({ kind: 'control' }, async (tx) => viewProxyLink(tx, code, await dbNow(tx)));
  if (!view) return invalidLink();
  return jsonOk(
    {
      data: {
        kind: view.kind,
        kind_label: view.kind_label,
        practice: view.practice,
        owner_name: view.owner_name,
        property: view.property,
        notice: { version: PROXY_NOTICE_VERSION, paragraphs: proxyNoticeParagraphsFor(view.practice.name, PROXY_NOTICE_VERSION, view.kind) },
        transcript_notice: standardNotice(TRANSCRIPT_NOTICE_TYPE),
        principal_notice: standardNotice(PRINCIPAL_NOTICE_TYPE),
        statement: {
          version: PROXY_STATEMENT_VERSION,
          sentences: proxyStatementSentencesFor(view.practice.name),
          consent_sentence: proxyConsentSentenceFor(view.practice.name),
        },
      },
    },
    { headers: PUBLIC_HEADERS },
  );
}
