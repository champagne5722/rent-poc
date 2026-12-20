import { describe, expect, it } from 'vitest';
import type { InspectionConfirmation, InspectionView } from '../inspection-records/types';
import type { CaseDetailMember } from './view';
import { canRecordOnSite, completionNote, confirmationText, handoverKinds, onSiteDialogText, tenantRows } from './handover';

// 點交與修繕頁籤的點交部分（#1040）：誰要確認、現場確認能不能按、確認寫成什麼字、完成時寫什麼。純函式。

const member = (over: Partial<CaseDetailMember>): CaseDetailMember => ({ id: 'M', relationLabel: '承租人', name: '李承租', email: null, partyId: 'P1', tenant: true, joinedOn: '2026-12-01', active: true, ...over });
const conf = (over: Partial<InspectionConfirmation>): InspectionConfirmation => ({ partyId: 'P1', partyName: '李承租', relation: 'lessee', confirmedAt: '2026-12-02T01:00:00Z', method: 'link', recordedByName: null, ...over });
const view = (state: InspectionView['record']['state']): Pick<InspectionView, 'record'> => ({ record: { state } as InspectionView['record'] });

describe('要確認的承租人', () => {
  it('列出有效的承租人與共同承租人，出租人與已結束的成員不列', () => {
    const rows = tenantRows(
      [member({}), member({ id: 'M2', partyId: 'P2', name: '張共同', relationLabel: '共同承租人' }), member({ id: 'M3', partyId: 'P3', name: '王出租', tenant: false }), member({ id: 'M4', partyId: 'P4', name: '舊人', active: false })],
      [],
    );
    expect(rows.map((r) => [r.partyId, r.name, r.relationLabel, r.confirmed])).toEqual([
      ['P1', '李承租', '承租人', null],
      ['P2', '張共同', '共同承租人', null],
    ]);
  });

  it('已確認的人帶確認方式與記錄人；不在成員裡的確認紀錄仍列出', () => {
    const rows = tenantRows([member({})], [conf({ method: 'on_site', recordedByName: '業務小明' }), conf({ partyId: 'P9', partyName: '前承租', method: 'link' })]);
    expect(rows[0].confirmed).toMatchObject({ method: 'on_site', recordedByName: '業務小明' });
    expect(rows.map((r) => r.name)).toEqual(['李承租', '前承租']);
  });

  it('沒有 partyId 的成員（別的組織看到的）不列，不能替他記錄', () => {
    expect(tenantRows([member({ partyId: null })], [])).toEqual([]);
  });
});

describe('現場確認能不能按', () => {
  const row = (confirmed: boolean) => ({ partyId: 'P1', name: '李承租', relationLabel: '承租人', confirmed: confirmed ? { at: 'x', method: 'link' as const, recordedByName: null } : null });
  it('只有待承租人確認、能寫入、這位還沒確認時能按', () => {
    expect(canRecordOnSite(view('pending_lessee_confirmation'), true, row(false))).toBe(true);
    expect(canRecordOnSite(view('pending_lessee_confirmation'), false, row(false))).toBe(false);
    expect(canRecordOnSite(view('pending_lessee_confirmation'), true, row(true))).toBe(false);
    expect(canRecordOnSite(view('draft'), true, row(false))).toBe(false);
    expect(canRecordOnSite(view('confirmed'), true, row(false))).toBe(false);
  });
});

describe('文字', () => {
  it('確認方式：現場確認寫記錄人，連結確認寫承租人本人', () => {
    expect(confirmationText({ method: 'on_site', recordedByName: '業務小明' })).toBe('現場確認，記錄人：業務小明');
    expect(confirmationText({ method: 'link', recordedByName: null })).toBe('承租人本人確認');
  });

  it('現場確認的確認視窗寫明記錄的是誰、記錄後不能撤銷', () => {
    const t = onSiteDialogText('李承租');
    expect(t.title).toBe('記錄李承租的現場確認');
    expect(t.body).toContain('不能撤銷');
  });

  it('完成時寫什麼（R11）：自管雙方確認即進結算中；代管、包租、轉租等點交證明完成簽章', () => {
    expect(completionNote('move_out', 'confirmed', false)).toContain('結算中');
    expect(completionNote('move_out', 'confirmed', true)).toContain('點交證明');
    expect(completionNote('move_out', 'pending_lessee_confirmation', true)).toBeNull();
    expect(completionNote('move_in', 'confirmed', true)).toBeNull();
  });
});

describe('哪兩種點交要畫', () => {
  it('租賃類案件：生效中只有入住；退租中以後兩種都有；委託類案件沒有', () => {
    expect(handoverKinds('lease', 'active', [])).toEqual(['move_in']);
    expect(handoverKinds('lease', 'move_out', [])).toEqual(['move_in', 'move_out']);
    expect(handoverKinds('master_lease', 'closed', [])).toEqual(['move_in', 'move_out']);
    expect(handoverKinds('management', 'active', [])).toEqual([]);
  });
  it('生效中但已經有退租點交（取消退租前留下的草稿）也畫出來', () => {
    expect(handoverKinds('lease', 'active', ['move_out'])).toEqual(['move_in', 'move_out']);
  });
});
