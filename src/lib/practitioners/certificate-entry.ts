// 執業人員本人登錄證書與建立任職的條件（MIL-111，ADR-0022 決議 9，P0-24 AC3）。純函式，沒有 I/O。
// 「我的證書」的畫面與伺服器（applicant.ts）用同一份：告知同意、這張證書有沒有未失效的任職。

import type { ConsentDecision } from '../consent';
import type { MyCertificate, MyEmployment } from './applicant';

/** 「證書資料個資告知」走到哪一步。舊版本的表態不算，要重新表態。 */
export type CertificateNoticeStep = 'ask' | 'agreed' | 'objected';

export function certificateNoticeStep(consent: { decision: ConsentDecision; isCurrentVersion: boolean } | null): CertificateNoticeStep {
  if (consent === null || !consent.isCurrentVersion) return 'ask';
  return consent.decision === 'agree' ? 'agreed' : 'objected';
}

/** 這張證書在目前的執業主體有沒有未失效的任職（待驗證或已驗證）。 */
export function hasLiveEmployment(employments: ReadonlyArray<Pick<MyEmployment, 'practitionerId' | 'state'>>, certificateId: string): boolean {
  return employments.some((e) => e.practitionerId === certificateId && e.state !== 'lapsed');
}

/**
 * 選了一種證書之後，登錄區塊要做的事：
 * - create_employment：證書已驗證，這裡還沒有任職。換公司時不重送證書，只建任職。
 * - nothing_to_do：證書已驗證，也有任職。
 * - submit_certificate：還沒登錄、待驗證或已失效，送證書。
 */
export type CertificateEntryMode = 'create_employment' | 'nothing_to_do' | 'submit_certificate';

export function certificateEntryMode(
  certificate: Pick<MyCertificate, 'id' | 'state'> | undefined,
  employments: ReadonlyArray<Pick<MyEmployment, 'practitionerId' | 'state'>>,
): CertificateEntryMode {
  if (certificate?.state !== 'verified') return 'submit_certificate';
  return hasLiveEmployment(employments, certificate.id) ? 'nothing_to_do' : 'create_employment';
}
