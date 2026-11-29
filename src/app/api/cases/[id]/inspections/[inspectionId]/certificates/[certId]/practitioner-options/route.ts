import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { certificateIdsOf, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { loadCertificateForIssue } from '@/lib/inspection-certificates/send-flow';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { loadSeatOptions } from '@/lib/practitioner-assignment/service';

// 點交證明送簽時，專任管理人員的候選清單（MIL-138 畫面段，補丁 A）。
// 租賃代管案件的合約沒有專任管理人員席位，畫面要讓使用者選人。候選清單依證明的席位算，合約的 route 給不出。
// 權限與送簽相同：inspection_certificate.issue，只有主辦組織的成員。證明不存在、不屬於這筆點交紀錄、別的組織的，都是 404。
// 只有尚未送簽的證明需要選人，其他狀態回 409 wrong_state。
// 候選清單只列自家組織的執業主體與人員，只有姓名（MIL-200）。登錄查詢在交易外（ADR-0012 決議 10）。
// 回應：200 { data: SeatOptions }。

export async function GET(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const loaded = await loadCertificateForIssue(ids);
  if (!loaded.ok) return loaded.response;
  if (loaded.certificate.state !== 'generated') return jsonError(409, '只有尚未送簽的點交證明需要選專任管理人員', 'wrong_state');
  const options = await loadSeatOptions(loaded.facts.routing, getPracticeRegistry(), new Date().toISOString());
  return jsonOk({ data: options });
}
