import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { generateCertificatePdf, INSPECTION_KIND_TEXT, CERTIFICATE_PAGE_SIZE, CERTIFICATE_TITLE } from '@/lib/inspection-certificates/pdf';
import { certificateIdsOf, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { CertificateMembersChanged, parsePractitionerInput, prepareCertificateSend, sendBlockedResponse, verifyCertificateSend } from '@/lib/inspection-certificates/send-flow';
import { certificateSendKey, signersOnPage } from '@/lib/inspection-certificates/send';
import type { CertificateSendContext } from '@/lib/inspection-certificates/subscriber';
import { ProxyOwnerSignRefusal } from '@/lib/send-preconditions/proxy-owner';
import { certificateSubject, signing, signingErrorResponse } from '@/lib/signing-module';

// 點交證明送簽（MIL-138 段二決定 4、5、6）：權限、檢查、產出 PDF、交給簽署模組。
// 權限是 inspection_certificate.issue，只有主辦組織的成員。
// 簽署序列由規則表產生（簽章規則表版本 3）：租賃代管是承租人、出租人、專任管理人員；
// 轉租是承租人、專任管理人員、出租人；包租是出租人、專任管理人員、包租業。多位承租人全部都是簽署人。
// 缺少可簽章的專任管理人員等原因時回 400 加原因清單，不建立簽署任務。
// body（選填）：{ practitioner?: { entityId, practitionerId, partySignerId? } }。沒有帶時沿用合約上的專任管理人員指派。
// 專任管理人員的簽章紀錄與規則列在送簽的同一個交易寫入，送簽失敗時不留紀錄。
// 簽署人的姓名印在證明上，簽的人都看得到：讀完資料到送出之間有人改了承租人或姓名，回 409（members_changed），不送。
// 回應：200 { data: { id, mock, notices } }。

export async function POST(request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parsePractitionerInput(await readJson(request));
  if (!parsed.ok) return parsed.response;
  const prepared = await prepareCertificateSend(ids, parsed.value);
  if (!prepared.ok) return prepared.response;
  const { certificate, evaluation, facts } = prepared;
  if (certificate.state !== 'generated') return jsonError(409, '只有尚未送簽的點交證明能送簽', 'wrong_state');
  if (!evaluation.ok) return sendBlockedResponse(evaluation);

  const { pdf, pages } = await generateCertificatePdf({
    content: certificate.content,
    partyLines: evaluation.partyLines,
    seats: evaluation.seats,
  });
  const context: CertificateSendContext = {
    kind: 'certificate_send',
    ruleId: evaluation.plan.baseRuleId,
    ruleVersion: evaluation.plan.ruleVersion,
    records: evaluation.records,
  };
  const label = certificate.content.caseTitle ?? certificate.id.slice(-8);
  const sentKey = certificateSendKey(facts);
  try {
    const task = await signing.send(
      certificateSubject(certificate.id),
      { fileName: `${CERTIFICATE_TITLE}（${INSPECTION_KIND_TEXT[certificate.kind]}）-${label}`, pdf, pageSize: CERTIFICATE_PAGE_SIZE },
      signersOnPage(evaluation.signers, pages.signaturePage),
      // 送簽當下的簽署人要和上面讀到的一致（#1783）：中間被改過就不送，請人重新確認
      { context, verifyInTx: (tx) => verifyCertificateSend(tx, certificate.id, sentKey) },
    );
    return jsonOk({ data: { id: certificate.id, mock: task.mode === 'mock', notices: evaluation.notices } });
  } catch (e) {
    // 代辦帳號的線上簽署擋（MIL-258 資料段二）：prepareCertificateSend 已先擋，這裡是交易內的最後防線
    if (e instanceof ProxyOwnerSignRefusal) return jsonError(e.status, e.message, { extra: { code: e.code } });
    if (e instanceof CertificateMembersChanged) return jsonError(e.status, e.message, e.code);
    return signingErrorResponse(e, '送簽失敗');
  }
}
