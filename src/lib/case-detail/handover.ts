import type { CaseState } from '../case-model';
import type { InspectionConfirmation, InspectionKind, InspectionView } from '../inspection-records/types';
import type { CaseDetailMember } from './view';

// 新版案件詳情「點交與修繕」頁籤的點交部分（#1040，規格 #1028 的 R5、R6、R9、R11）。純函式，只管畫面層，不改權限與狀態轉移。
// 權限與狀態的判斷在 API（inspection.record、案件狀態）；這裡只決定畫什麼、寫什麼字。

export interface TenantConfirmRow {
  partyId: string;
  name: string;
  relationLabel: string;
  confirmed: { at: string; method: InspectionConfirmation['method']; recordedByName: string | null } | null;
}

/**
 * 每位要確認的承租人（有效的承租人與共同承租人）。沒有 partyId 的成員是別的組織看到的，不能替他記錄，不列。
 * 已確認但不在目前成員裡的人（成員後來換了人）仍列出，確認紀錄不消失。
 */
export function tenantRows(members: readonly CaseDetailMember[], confirmations: readonly InspectionConfirmation[]): TenantConfirmRow[] {
  const byParty = new Map(confirmations.map((c) => [c.partyId, c]));
  const rows: TenantConfirmRow[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    if (!m.active || !m.tenant || !m.partyId || seen.has(m.partyId)) continue;
    seen.add(m.partyId);
    const c = byParty.get(m.partyId);
    rows.push({ partyId: m.partyId, name: m.name, relationLabel: m.relationLabel, confirmed: c ? { at: c.confirmedAt, method: c.method, recordedByName: c.recordedByName } : null });
  }
  for (const c of confirmations) {
    if (seen.has(c.partyId)) continue;
    rows.push({ partyId: c.partyId, name: c.partyName, relationLabel: c.relation === 'co_lessee' ? '共同承租人' : '承租人', confirmed: { at: c.confirmedAt, method: c.method, recordedByName: c.recordedByName } });
  }
  return rows;
}

/** 這一列能不能按「記錄現場確認」。平台不代承租人確認，記錄是出租方或主辦組織在現場看到承租人確認之後做的。 */
export function canRecordOnSite(view: Pick<InspectionView, 'record'>, canWrite: boolean, row: Pick<TenantConfirmRow, 'confirmed'>): boolean {
  return canWrite && view.record.state === 'pending_lessee_confirmation' && row.confirmed === null;
}

export function confirmationText(c: Pick<InspectionConfirmation, 'method' | 'recordedByName'>): string {
  return c.method === 'on_site' ? `現場確認，記錄人：${c.recordedByName ?? '未知'}` : '承租人本人確認';
}

/** 現場確認的確認視窗。記錄之後不能撤銷（確認列只增不改），所以先確認。 */
export function onSiteDialogText(name: string) {
  return {
    title: `記錄${name}的現場確認`,
    body: `請在${name}已經在現場確認這份點交紀錄之後再記錄。記錄後不能撤銷，點交紀錄會鎖定。`,
    ok: '記錄現場確認',
    cancel: '取消',
    busy: '記錄中…',
    done: (n: string) => `已記錄${n}的現場確認`,
  };
}

/** 退租點交確認完成之後寫什麼（R11）。入住點交與還沒確認完成的紀錄不寫。 */
export function completionNote(kind: InspectionKind, state: InspectionView['record']['state'], awaitsCertificate: boolean): string | null {
  if (kind !== 'move_out' || state !== 'confirmed') return null;
  return awaitsCertificate ? '承租人已確認。點交證明完成簽章，或記錄點交證明在系統外完成之後，案件才進入結算中。' : '雙方已確認，案件進入結算中。';
}

/** 畫哪幾種點交。租賃類案件生效中以後有入住；退租中以後有退租，生效中已有退租點交（取消退租前留下的草稿）時也畫。委託類案件沒有點交。 */
export function handoverKinds(caseKind: string, state: CaseState, existing: readonly InspectionKind[]): InspectionKind[] {
  if (caseKind === 'management' || caseKind === 'letting_mandate') return [];
  const kinds: InspectionKind[] = ['move_in'];
  if (state !== 'active' || existing.includes('move_out')) kinds.push('move_out');
  return kinds;
}
