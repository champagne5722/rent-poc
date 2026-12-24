import type { Manager } from '../case-model';
import type { AssetFact, AssetHolding } from '../asset-list/row';

// 資產詳情屬性欄的文字（#888）。純函式，不讀資料。

const NO_ARRANGEMENT = '還沒有出租安排';

/**
 * 出租方式：每個租賃單位由 case-model 的 deriveOwnerUnitView 推導（asset-list 的 AssetUnit.rentalMode）；
 * 這裡只把各單位的結果合成一句，不自己判斷。各單位相同時只寫一次，不同時每種寫出租賃單位數。
 */
export function rentalModeSummary(units: readonly { rentalMode: string | null }[]): string {
  const modes = units.map((u) => u.rentalMode ?? NO_ARRANGEMENT);
  const distinct = [...new Set(modes)];
  if (distinct.length === 0) return NO_ARRANGEMENT;
  if (distinct.length === 1) return distinct[0];
  return distinct.map((m) => `${m}（${modes.filter((x) => x === m).length} 個租賃單位）`).join('、');
}

/**
 * 持有方式與依據：同名的列合成一列。公同共有一定寫出依據，資料沒有記時寫「未載明」（data-model 2.1：依據記未載明）。
 */
export function holdingFacts(holding: AssetHolding): AssetFact[] {
  const out: AssetFact[] = [{ label: '持有方式', value: holding.text }];
  for (const line of holding.lines) {
    // 公同共有的「共有人」也是所有權人：屬性欄統一寫「所有權人」
    const label = line.label === '共有人' ? '所有權人' : line.label;
    const same = out.find((f) => f.label === label);
    if (same) same.value = `${same.value}、${line.value}`;
    else out.push({ label, value: line.value });
  }
  if (holding.form === 'joint_ownership' && !out.some((f) => f.label === '依據')) out.push({ label: '依據', value: '未載明' });
  return out;
}

/** 屬性欄的管理方：由 case-model 的 deriveManagers 推導，這裡只排成一句。 */
export function managersText(managers: readonly Manager[]): string {
  return managers.length > 0 ? managers.map((m) => `${m.hostOrgName}（${m.caseName}）`).join('、') : '沒有委託的管理方';
}

/** 屬性欄的動產：服務類另寫，不計入件數（data-model 2.2 資產清冊）。 */
export function movablesText(movables: readonly { service: boolean }[]): string {
  const goods = movables.filter((m) => !m.service).length;
  const services = movables.length - goods;
  if (movables.length === 0) return '沒有放在這件資產裡的動產';
  return `${goods} 項放在這件資產裡${services > 0 ? `（另有 ${services} 項服務）` : ''}`;
}

export interface LiveMovableHolder {
  name: string;
  /** 資料庫的持有方式：sole、common、joint、trust。 */
  mode: string;
  shareNum: number | null;
  shareDen: number | null;
}

const MOVABLE_MODE_LABEL: Record<string, string> = { sole: '單獨所有', common: '分別共有', joint: '公同共有', trust: '信託' };

/** 動產的持有：沒有有效的持有關係是歸屬待確認。例如「分別共有：甲 1/2、乙 1/2」。 */
export function movableHoldingText(holders: readonly LiveMovableHolder[]): string {
  if (holders.length === 0) return '歸屬待確認';
  const label = MOVABLE_MODE_LABEL[holders[0].mode] ?? holders[0].mode;
  const names = holders.map((h) => (h.shareNum !== null && h.shareDen !== null && holders.length > 1 ? `${h.name} ${h.shareNum}/${h.shareDen}` : h.name));
  return `${label}：${names.join('、')}`;
}

/** 資料庫的所有權部型態換成持有方式。信託不在所有權部：謄本有信託登記時才是信託，由 livePropertyHolding 判斷。 */
export interface LiveRosterRow {
  holderMasked: string;
  shareNum: number | null;
  shareDen: number | null;
}

export interface LiveTrust {
  registeredOwner: string;
  /** 沒有這個欄位是唯讀成員（#416、#1272）：持有方式的文字與「關係人」那一列都不寫，不留空白。 */
  relatedParties?: string;
  registrationStatus: string;
  leaseClause: string;
}

/**
 * 物件的持有方式（資料庫版）。所有權部的型態是單獨所有、分別共有或公同共有；謄本有信託登記時，持有方式是信託。
 * 公同共有的依據：持有關係表有欄位，但沒有對組織開放的讀取函式；謄本送件也不記，所以一律不給依據，由 holdingFacts 寫「未載明」。
 * 信託的依據：信託登記的狀態與出租權限條款，來自謄本送件的信託欄位。
 */
export function livePropertyHolding(input: { ownershipType: 'sole' | 'common' | 'joint'; rows: readonly LiveRosterRow[]; trust: LiveTrust | null }): AssetHolding {
  const fraction = (r: LiveRosterRow) => (r.shareNum !== null && r.shareDen !== null ? ` ${r.shareNum}/${r.shareDen}` : '');
  if (input.trust) {
    const t = input.trust;
    return {
      form: 'trust',
      text: t.relatedParties === undefined ? `信託（受託人 ${t.registeredOwner}）` : `信託（受託人 ${t.registeredOwner}；關係人 ${t.relatedParties}）`,
      lines: [
        { label: '受託人', value: t.registeredOwner },
        ...(t.relatedParties === undefined ? [] : [{ label: '關係人', value: t.relatedParties }]),
        { label: '依據', value: `信託登記${t.registrationStatus ? `（${t.registrationStatus}）` : ''}${t.leaseClause ? `；${t.leaseClause}` : ''}` },
      ],
    };
  }
  switch (input.ownershipType) {
    case 'sole':
      return { form: 'sole', text: '單獨所有', lines: input.rows.map((r) => ({ label: '所有權人', value: r.holderMasked })) };
    case 'common':
      return { form: 'tenants_in_common', text: '分別共有', lines: input.rows.map((r) => ({ label: '所有權人', value: `${r.holderMasked}${fraction(r)}` })) };
    case 'joint':
      return { form: 'joint_ownership', text: '公同共有', lines: input.rows.map((r) => ({ label: '共有人', value: r.holderMasked })) };
  }
}
