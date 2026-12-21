import { ASSET_HEALTH_LABEL, type AssetHealth, type PropertyAssetRow } from '../../asset-list/row';
import type { AccountEmail } from './codes';

// 畫面版（mock-data）與資料庫種子推導的物件狀態比對（#937）。純函式：規格那一邊（seed-drift-spec.ts 由示範資料規格推導的物件）與資料庫的資產列表列（同一個帳號看到的）逐物件比對
// 健康度與各租賃單位的案件狀態，回傳不一致的項目。規格那一邊的 id 是物件代號，用地址對到資料庫的列。

export interface AssetDrift {
  /** 比對項目的識別：帳號、物件代號與比對的欄位。KNOWN_SEED_DRIFT 用它登記。 */
  key: string;
  /** 給人看的說明：物件代號、地址與兩邊的值。 */
  text: string;
}

/** 規格那一邊的物件（seed-drift-spec.ts 由示範資料規格推導）：只有比對用到的欄位。 */
export interface SpecProperty {
  /** 物件代號。 */
  id: string;
  title: string;
  health: AssetHealth;
  units: { label: string; cases: { caseName: string; stateLabel: string }[] }[];
}

const casesText = (u: { cases: readonly { caseName: string; stateLabel: string }[] } | undefined) => (u ? u.cases.map((c) => `${c.caseName}（${c.stateLabel}）`).sort().join('、') || '沒有進行中的案件' : '沒有這個租賃單位');

export function assetDriftOf(email: AccountEmail, mock: readonly SpecProperty[], live: readonly PropertyAssetRow[]): AssetDrift[] {
  const out: AssetDrift[] = [];
  const liveByTitle = new Map(live.map((r) => [r.title, r]));
  for (const m of mock) {
    const code = m.id;
    const l = liveByTitle.get(m.title);
    if (!l) {
      out.push({ key: `${email} ${code} 物件`, text: `${email} ${code}（${m.title}）：畫面版有這個物件，資料庫讀不到` });
      continue;
    }
    if (m.health !== l.health) {
      out.push({
        key: `${email} ${code} 健康度`,
        text: `${email} ${code}（${m.title}）健康度：畫面版「${ASSET_HEALTH_LABEL[m.health]}」，資料庫「${ASSET_HEALTH_LABEL[l.health]}」（${l.healthReasons.join('；') || '沒有訊號'}）`,
      });
    }
    const labels = [...new Set([...m.units.map((u) => u.label), ...l.units.map((u) => u.label)])];
    for (const label of labels) {
      const a = casesText(m.units.find((u) => u.label === label));
      const b = casesText(l.units.find((u) => u.label === label));
      if (a !== b) out.push({ key: `${email} ${code} ${label} 案件`, text: `${email} ${code}（${m.title}）${label} 的案件：畫面版「${a}」，資料庫「${b}」` });
    }
  }
  const mockTitles = new Set(mock.map((r) => r.title));
  for (const l of live) {
    if (l.established && !mockTitles.has(l.title)) out.push({ key: `${email} ${l.title} 物件`, text: `${email}（${l.title}）：資料庫有這個物件，畫面版沒有` });
  }
  return out;
}

const VACANCY_RE17 = '「空置 77 天」的起日 2026-10-01 在資料庫沒有來源：RE-17 沒有過去的租約，也沒有公開中的刊登（資產健康度的訊號）。';
const OVERDUE_L05E = '「應收期別逾期」來自 L-05e；資料庫已有 L-05e 最後一個已到期、未入帳的期別，但資產健康度的推導（asset-list/live-health.ts）還沒有讀逾期的訊號（#1113）。';
const UNIT_0001_ARCHIVED = 'D 讀不到 0001 這個租賃單位：D 先受託管理（M-05b），再受託招租（R-06b），接受後一份申請時封存了前一份申請帶來的物件列；R-06b 到期之後，D 在 0001 只剩那一列封存的，資產列表不列。L-05b 本身已生效。';

/** 同一個原因、好幾個帳號看到的同一個差異。 */
const sameDriftFor = (emails: readonly string[], item: string, reason: string) => emails.map((email) => ({ key: `${email} ${item}`, reason }));

/**
 * 種子做不到、所以示範站上暫時和畫面版不同的項目。每一項寫明原因（對到 seed/blocked.ts 的做不到項目）。
 * 種子補上後兩邊一致，比對測試會要求從這裡移除。
 */
export const KNOWN_SEED_DRIFT: ReadonlyArray<{ key: string; reason: string }> = [
  // 同一家業者先受託管理、再受託招租，招租到期之後讀不到租賃單位
  { key: 'd.admin@example.com RE-03 健康度', reason: `${UNIT_0001_ARCHIVED}所以算不出「租約 60 天內到期」。` },
  { key: 'd.admin@example.com RE-03 0001 套房 案件', reason: UNIT_0001_ARCHIVED },
  // 健康度訊號（blocked.ts 的 health）
  { key: 'chen.ming@example.com RE-04 健康度', reason: '「確認當事人卡住超過 7 天」來自 L-02；資料庫的健康度推導還沒有這個訊號（#1113）。L-02 的紙本同意書已在待核對（#1207）。' },
  ...sameDriftFor(['lin@example.com', 'd.admin@example.com'], 'RE-17 健康度', VACANCY_RE17),
  ...sameDriftFor(['wang@example.com', 'a.admin@example.com'], 'RE-07 健康度', OVERDUE_L05E),
];
