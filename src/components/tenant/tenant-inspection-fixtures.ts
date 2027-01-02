// 承租人「點交」分頁測試共用的資料（MIL-141 畫面段 B）。只給測試用。

import type { TenantCertificateStatus, TenantInspectionConfirmation, TenantInspectionPhoto, TenantInspectionSupplement, TenantInspectionView } from '@/lib/tenant/views';

export const CASE_ID = '01HZ0000000000000000000001';
export const MOVE_IN_ID = '01HZ0000000000000000000010';
export const MOVE_OUT_ID = '01HZ0000000000000000000020';
export const CERT_ID = '01HZ0000000000000000000030';

export type ViewState = TenantInspectionView['record']['state'];

export interface ViewOptions {
  id?: string;
  kind?: 'move_in' | 'move_out';
  state?: ViewState;
  confirmations?: TenantInspectionConfirmation[];
  required?: number;
  extra?: Partial<TenantInspectionView>;
}

export const me = (confirmedAt = '2026-11-29T04:00:00.000Z'): TenantInspectionConfirmation => ({ partyName: '王承租', relation: 'lessee', confirmedAt, isMe: true });
export const other = (confirmedAt = '2026-11-29T05:00:00.000Z'): TenantInspectionConfirmation => ({ partyName: '林共同', relation: 'co_lessee', confirmedAt, isMe: false });

export function view({ id = MOVE_IN_ID, kind = 'move_in', state = 'pending_lessee_confirmation', confirmations = [], required = 1, extra = {} }: ViewOptions = {}): TenantInspectionView {
  return {
    record: {
      id,
      caseId: CASE_ID,
      kind,
      state,
      inspectedOn: '2026-11-29',
      meters: { electricity: 1234.5, gas: 88, water: null },
      rows: [
        { rowNo: 0, name: '冷氣', quantity: 2, repair: 'landlord', condition: '正常', note: '遙控器兩支' },
        { rowNo: 1, name: '熱水器', quantity: 1, repair: 'tenant', condition: '有水垢', note: '' },
      ],
      note: '客廳牆面有一處舊的水漬',
      createdAt: '2026-11-29T01:00:00.000Z',
      submittedAt: '2026-11-29T02:00:00.000Z',
      confirmedAt: state === 'confirmed' ? '2026-11-29T06:00:00.000Z' : null,
      deemedCompletedAt: state === 'deemed_completed' ? '2026-12-20T06:00:00.000Z' : null,
      deemedNoticeId: null,
    },
    photos: [],
    supplements: [],
    confirmations,
    progress: { requiredCount: required, confirmedCount: confirmations.length },
    demand: { notices: [], latestDeadlineOn: null, deadlinePassed: false },
    comparison: null,
    certificateExternalCompletion: null,
    ...extra,
  };
}

export function photo(id: string, extra: Partial<TenantInspectionPhoto> = {}): TenantInspectionPhoto {
  return { id, recordId: MOVE_IN_ID, supplementId: null, rowNo: null, caption: '', fileName: `${id}.jpg`, contentType: 'image/jpeg', byteSize: 1000, createdAt: '2026-11-29T01:30:00.000Z', ...extra };
}

export function supplement(id: string, extra: Partial<TenantInspectionSupplement> = {}): TenantInspectionSupplement {
  return { id, recordId: MOVE_IN_ID, authorSide: 'lessee_side', authorName: '王承租', stance: 'note', body: '冷氣有異音', createdAt: '2026-11-29T07:00:00.000Z', ...extra };
}

export function certificate(extra: Partial<TenantCertificateStatus> = {}): TenantCertificateStatus {
  return {
    id: CERT_ID,
    inspectionId: MOVE_OUT_ID,
    kind: 'move_out',
    state: 'signing',
    lapseReason: null,
    contentIntact: true,
    canDownload: true,
    sentAt: '2026-12-01T02:00:00.000Z',
    completedAt: null,
    lapsedAt: null,
    ...extra,
  };
}
