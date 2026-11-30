// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { OwnerMandateRequest, OwnerRequestConsentUnit, OwnerUnitOptions } from '@/lib/types';
import OwnerRequestDetail from './OwnerRequestDetail';

// 屋主的申請詳情上的共有人同意書面板（MIL-227 畫面段丙）。面板自己讀同意書，單獨所有的單位會自己隱藏，
// 那一段在 CoOwnerConsentPanel.test.ts。這裡把面板換成只輸出 props 的替身，檢查詳情頁給了每個單位什麼目標。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/requests/R1',
}));

vi.mock('@/components/ownership/CoOwnerConsentPanel', () => ({
  default: (props: { propertyId: string; request: { requestId: string; unitId: string; open: boolean; unitLabel?: string } }) =>
    createElement('div', {
      'data-testid': 'consent-panel',
      'data-request': props.request.requestId,
      'data-unit': props.request.unitId,
      'data-property': props.propertyId,
      'data-open': String(props.request.open),
      'data-label': props.request.unitLabel ?? '',
    }),
}));

const ID = '01JREQ0000000000000000001';

const request = (extra: Partial<OwnerMandateRequest> = {}): OwnerMandateRequest => ({
  id: ID,
  kind: 'master_lease',
  kind_label: '住宅包租申請',
  status: 'accepted',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: null,
  submitted_at: '2026-11-11T02:00:00.000Z',
  withdrawn_at: null,
  accepted_at: '2026-11-12T02:00:00.000Z',
  closed_at: null,
  closed_by: null,
  practice: { name: '北辰租賃', tax_id: '24680135', verified_kinds: ['master_lease'] },
  draft: null,
  has_transcript: false,
  confirmed_unit_id: null,
  unit_ids: ['U1', 'U2'],
  consent_notice: null,
  progress: null,
  principal_notice: { recorded: true, is_submitter: true },
  ...extra,
});

const options: OwnerUnitOptions = { groups: [], states: {} };

const units: OwnerRequestConsentUnit[] = [
  { unitId: 'U1', propertyId: 'P1', label: '台北市大安區和平東路一段 1 號（整戶）' },
  { unitId: 'U2', propertyId: 'P2', label: '台北市中山區南京東路二段 2 號（分租 301）' },
];

const render = (r: OwnerMandateRequest, consentUnits?: OwnerRequestConsentUnit[], contractSent?: boolean) =>
  renderToStaticMarkup(createElement(OwnerRequestDetail, { initial: r, options, consentUnits, contractSent }));

const panels = (html: string) => html.match(/<div data-testid="consent-panel"[^>]*>/g) ?? [];

describe('OwnerRequestDetail：共有人同意書面板', () => {
  it('已接受（合約還沒送出）：每個單位各有一個面板，能上傳', () => {
    const found = panels(render(request(), units));
    expect(found).toHaveLength(2);
    expect(found[0]).toContain(`data-request="${ID}"`);
    expect(found[0]).toContain('data-unit="U1"');
    expect(found[0]).toContain('data-property="P1"');
    expect(found[0]).toContain('data-open="true"');
    expect(found[1]).toContain('data-unit="U2"');
    expect(found[1]).toContain('data-property="P2"');
  });

  it('多個單位時帶地址與單位種類，用來分辨面板', () => {
    const found = panels(render(request(), units));
    expect(found[1]).toContain('data-label="台北市中山區南京東路二段 2 號（分租 301）"');
  });

  it('只有一個單位時不帶標籤', () => {
    const found = panels(render(request({ unit_ids: ['U1'] }), [units[0]]));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('data-label=""');
  });

  it('已接受而且合約已送出：面板是唯讀（open 為 false）', () => {
    const found = panels(render(request(), units, true));
    expect(found).toHaveLength(2);
    expect(found[0]).toContain('data-open="false"');
    expect(found[1]).toContain('data-open="false"');
  });

  it('已接受而且合約還沒送出：open 為 true', () => {
    expect(panels(render(request(), units, false))[0]).toContain('data-open="true"');
  });

  it('已完成與已結束：面板是唯讀（open 為 false）', () => {
    for (const status of ['completed', 'ended'] as const) {
      const found = panels(render(request({ status }), units));
      expect(found).toHaveLength(2);
      expect(found[0]).toContain('data-open="false"');
    }
  });

  it('載入沒有給單位（待屋主確認、待業者接受等）時沒有面板', () => {
    expect(panels(render(request({ status: 'pending_owner', unit_ids: [] })))).toHaveLength(0);
    expect(panels(render(request({ status: 'pending_practice' }), []))).toHaveLength(0);
  });
});
