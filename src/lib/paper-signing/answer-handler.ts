import { jsonError, jsonOk } from '../http';
import { withTx } from '../pg/database';
import { isWellFormedConfirmationCode } from './code';
import { answerConfirmation } from './public';
import { dispatchPaperEvent, invalidLink, parseAnswerBody, PUBLIC_HEADERS, type PaperEventIngest } from './route-support';
import { PAPER_PROCESSING_FAILED_MESSAGE } from './texts';

/**
 * 確認與否認兩個 route 共用的處理（MIL-248）。順序固定：
 * 1. 碼格式錯誤回 404（與無效連結相同）。
 * 2. 請求本文不正確回 400，版本過期回 409。這兩個錯誤與碼是否有效無關。
 * 3. 在 control 交易呼叫資料庫函式。無效的碼回 404。
 * 4. 交易提交之後才送事件給簽署模組。送事件失敗回 500，對方再按一次會重送同一個事件（冪等，簽署模組只處理一次）。
 * 回應只有這位對方自己的結果，不含別的對方的狀態，也不說明合約是否已完成。
 */
export async function handleAnswer(
  request: Request,
  code: string,
  answer: 'confirmed' | 'declined',
  ingest: PaperEventIngest,
): Promise<Response> {
  const body = await parseAnswerBody(request, answer);
  if (!body.ok) return body.response;
  if (!isWellFormedConfirmationCode(code)) return invalidLink();

  const result = await withTx({ kind: 'control' }, (tx) =>
    answerConfirmation(tx, code, {
      answer,
      noticeVersion: body.noticeVersion,
      statementVersion: body.statementVersion,
      reason: body.reason,
      userAgent: request.headers.get('user-agent'),
    }),
  );
  if (!result) return invalidLink();

  try {
    await dispatchPaperEvent(ingest, result);
  } catch (error) {
    console.error('[paper-signing] 送出事件給簽署模組失敗，對方重按一次會重送', error);
    return jsonError(500, PAPER_PROCESSING_FAILED_MESSAGE, { headers: PUBLIC_HEADERS });
  }
  return jsonOk({ data: { outcome: result.outcome } }, { headers: PUBLIC_HEADERS });
}
