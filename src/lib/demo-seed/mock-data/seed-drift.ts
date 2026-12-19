import { ASSET_HEALTH_LABEL, type AssetUnit, type PropertyAssetRow } from '../../asset-list/row';
import type { AccountEmail } from './codes';

// 畫面版（mock-data）與資料庫種子推導的物件狀態比對（#937）。純函式：兩邊的資產列表列（同一個帳號看到的）逐物件比對
// 健康度與各租賃單位的案件狀態，回傳不一致的項目。畫面版的列 id 是物件代號，用地址對到資料庫的列。

export interface AssetDrift {
  /** 比對項目的識別：帳號、物件代號與比對的欄位。KNOWN_SEED_DRIFT 用它登記。 */
  key: string;
  /** 給人看的說明：物件代號、地址與兩邊的值。 */
  text: string;
}

const casesText = (u: AssetUnit | undefined) => (u ? u.cases.map((c) => `${c.caseName}（${c.stateLabel}）`).sort().join('、') || '沒有進行中的案件' : '沒有這個租賃單位');

export function assetDriftOf(email: AccountEmail, mock: readonly PropertyAssetRow[], live: readonly PropertyAssetRow[]): AssetDrift[] {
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

const HANDOVER_P06 = '舊的包租 P-06 要退租點交才能結案，資料庫停在生效中（點交）。';
const LEASE_EXPIRING_L05B = '「租約 60 天內到期」來自 L-05b；L-05b 在資料庫停在草稿（仲介成交說明書），所以資料庫推導為正常。';
const VACANCY_RE17 = '「空置 77 天」的起日 2026-10-01 在資料庫沒有來源：RE-17 沒有過去的租約，也沒有公開中的刊登（資產健康度的訊號）。';
const OVERDUE_L05E = '「應收期別逾期」來自 L-05e；逾期要有未入帳的應收期別，入帳確認做不到（帳務），資料庫的健康度推導也還沒有這個訊號。';
const L06D = 'L-06d 要退租點交才能進結算中，資料庫停在生效中（點交）。';
const L05C = 'L-05c 是仲介成交的租約，要先完成不動產說明書，資料庫停在草稿（仲介成交說明書）。';

/** 同一個原因、好幾個帳號看到的同一個差異。 */
const sameDriftFor = (emails: readonly string[], item: string, reason: string) => emails.map((email) => ({ key: `${email} ${item}`, reason }));

/**
 * 種子做不到、所以示範站上暫時和畫面版不同的項目。每一項寫明原因（對到 seed/blocked.ts 的做不到項目）。
 * 種子補上後兩邊一致，比對測試會要求從這裡移除。
 */
export const KNOWN_SEED_DRIFT: ReadonlyArray<{ key: string; reason: string }> = [
  // 點交（blocked.ts 的 handovers）：要退租點交才能往下走的案件停在生效中
  { key: 'lin@example.com RE-01 整戶 案件', reason: '舊約 L-06a 要退租點交才能結案，資料庫停在生效中（點交）。' },
  ...sameDriftFor(['chen.ming@example.com', 'd.admin@example.com'], 'RE-03 0004 雅房 案件', L06D),
  ...sameDriftFor(['haoju.admin@example.com', 'b.admin@example.com'], 'RE-10 0001 套房 案件', `${HANDOVER_P06}轉租 S-06a 同樣停在生效中。`),
  ...sameDriftFor(['haoju.admin@example.com', 'b.admin@example.com'], 'RE-10 0002 套房 案件', `${HANDOVER_P06}轉租 S-06b 要退租點交才能進結算中。`),
  ...['0003', '0004', '0005'].flatMap((unit) => sameDriftFor(['haoju.admin@example.com', 'b.admin@example.com'], `RE-10 ${unit} 套房 案件`, HANDOVER_P06)),
  { key: 'huang@example.com RE-06 整戶 案件', reason: '舊約 L-06c 要退租點交才能結案（點交）；L-05d 是仲介成交的租約，停在草稿（仲介成交說明書）。' },
  // 仲介成交的租約（blocked.ts 的 disclosure）：要先完成不動產說明書，資料庫停在草稿
  { key: 'chen.ming@example.com RE-03 0001 套房 案件', reason: 'L-05b 是仲介成交的租約，要先完成不動產說明書，資料庫停在草稿（仲介成交說明書）。' },
  ...sameDriftFor(['chen.ming@example.com', 'd.admin@example.com'], 'RE-03 健康度', LEASE_EXPIRING_L05B),
  { key: 'd.admin@example.com RE-03 0001 套房 案件', reason: 'L-05b 在資料庫停在草稿（仲介成交說明書）；D 在資料庫讀不到 0001 這個租賃單位（範圍外，見 #937 回報）。' },
  ...sameDriftFor(['chen.ming@example.com', 'a.admin@example.com'], 'RE-05 整戶 案件', L05C),
  { key: 'c.admin@example.com RE-05 健康度', reason: 'L-05c 停在草稿（仲介成交說明書），租約沒有送簽，C 的刊登 LS-07 沒有自動下架；資料庫從刊登的發布日算空置，推導為有風險。' },
  { key: 'c.admin@example.com RE-06 健康度', reason: 'L-05d 停在草稿（仲介成交說明書），租約沒有送簽，C 的刊登 LS-06 沒有自動下架；資料庫從刊登的發布日算空置，推導為有風險。' },
  // 共有人同意（case_consents）、帳務（ledger）與健康度訊號（health）
  { key: 'chen.ming@example.com RE-04 健康度', reason: '「確認當事人卡住超過 7 天」來自 L-02；資料庫的健康度推導還沒有這個訊號，L-02 的紙本同意書與法定代理也還寫不進去（共有人同意）。' },
  ...sameDriftFor(['lin@example.com', 'd.admin@example.com'], 'RE-17 健康度', VACANCY_RE17),
  ...sameDriftFor(['wang@example.com', 'a.admin@example.com'], 'RE-07 健康度', OVERDUE_L05E),
  // 代辦申請（blocked.ts 的 proxy）
  { key: 'e.partner1@example.com RE-14 物件', reason: 'RE-14 屬代辦帳號，由代辦申請建立；代辦申請做不到（代辦申請）。' },
  { key: 'lee.proxy@example.com 帳號', reason: '代辦帳號與它的組織由代辦申請建立；代辦申請做不到（代辦申請）。' },
];
