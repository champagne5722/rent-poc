import type { InspectionView } from '../inspection-records';
import type { CertificateContent } from './types';
import { buildCertificateContent } from './content';

// 點交證明模組的測試資料。只給測試引用。

export const SHA_A = 'a'.repeat(64);
export const SHA_B = 'b'.repeat(64);

export function inspectionView(over: Partial<InspectionView['record']> = {}): InspectionView {
  return {
    record: {
      id: '01JAAAAAAAAAAAAAAAAAAAAAAA',
      caseId: '01JBBBBBBBBBBBBBBBBBBBBBBB',
      kind: 'move_in',
      state: 'confirmed',
      inspectedOn: '2026-12-01',
      meters: { electricity: 1234.5, gas: 88, water: null },
      rows: [
        { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '正常', note: '' },
        { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', condition: '門把鬆動', note: '二手' },
      ],
      note: '交屋時雙方都在場',
      createdByPartyId: '01JCCCCCCCCCCCCCCCCCCCCCCC',
      createdAt: '2026-12-01T01:00:00.000Z',
      submittedAt: '2026-12-01T02:00:00.000Z',
      confirmedAt: '2026-12-01T03:30:00.000Z',
      deemedCompletedAt: null,
      deemedNoticeId: null,
      ...over,
    },
    photos: [
      { id: '01JPHOTO000000000000000001', recordId: '01JAAAAAAAAAAAAAAAAAAAAAAA', supplementId: null, rowNo: 0, caption: '冷氣外觀', fileName: 'ac.jpg', contentType: 'image/jpeg', byteSize: 1024, createdAt: '2026-12-01T01:10:00.000Z' },
      { id: '01JPHOTO000000000000000002', recordId: '01JAAAAAAAAAAAAAAAAAAAAAAA', supplementId: '01JSUPP0000000000000000001', rowNo: null, caption: '', fileName: 'wall.png', contentType: 'image/png', byteSize: 2048, createdAt: '2026-12-01T04:00:00.000Z' },
    ],
    supplements: [
      { id: '01JSUPP0000000000000000001', recordId: '01JAAAAAAAAAAAAAAAAAAAAAAA', authorSide: 'lessee_side', authorName: '王大同', stance: 'disagree', body: '牆面有一處水漬', createdAt: '2026-12-01T04:00:00.000Z' },
    ],
    confirmations: [{ partyId: '01JPARTY0000000000000000001', partyName: '王大同', relation: 'lessee', confirmedAt: '2026-12-01T03:30:00.000Z', method: 'link', recordedByName: null }],
    progress: { requiredCount: 1, confirmedCount: 1 },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false },
    comparison: null,
    certificateExternalCompletion: null,
  };
}

export const PHOTO_HASHES = new Map([
  ['01JPHOTO000000000000000001', SHA_A],
  ['01JPHOTO000000000000000002', SHA_B],
]);

export function certificateContent(caseKind: CertificateContent['caseKind'] = 'lease'): CertificateContent {
  const built = buildCertificateContent({
    view: inspectionView(),
    photoHashes: PHOTO_HASHES,
    caseKind,
    caseTitle: '信義路三段 3 樓',
    generatedAt: '2026-12-02T01:00:00.000Z',
  });
  if (!built.ok) throw new Error('測試資料應該組得出內容快照');
  return built.content;
}
