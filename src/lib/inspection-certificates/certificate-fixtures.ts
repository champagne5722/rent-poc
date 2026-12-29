import type { InspectionCertificateView } from '@/lib/inspection-certificates/types';

// 點交證明區塊測試用的資料（MIL-138 畫面段）。只給測試引用。

export function certificate(extra: Partial<InspectionCertificateView> = {}): InspectionCertificateView {
  return {
    id: '01HZ0000000000000000000020',
    caseId: '01HZ0000000000000000000001',
    inspectionId: '01HZ0000000000000000000010',
    kind: 'move_in',
    state: 'generated',
    lapseReason: null,
    content: {} as InspectionCertificateView['content'],
    contentSha256: 'a'.repeat(64),
    ruleId: null,
    ruleVersion: null,
    generatedByPartyId: 'P-LESSOR',
    createdAt: '2026-11-29T01:00:00.000Z',
    sentAt: null,
    completedAt: null,
    lapsedAt: null,
    contentIntact: true,
    canDownload: true,
    ...extra,
  };
}
