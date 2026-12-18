import { describe, expect, it } from 'vitest';
import { holdingFacts } from '../../asset-detail/derive';
import { readRepoFile } from '../../ui-structure/source-scan';
import { assetDetailAccountsFor, demoAssetDetail } from './asset-detail';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from './asset-list-rows';
import { demoCaseDetail } from './case-detail';
import { CASES } from './cases';
import { SPEC_BASE_DATE } from './dates';
import { propertyOfUnit } from './views';
import type { PropertyAssetRow } from '../../asset-list/row';
import { PROPERTIES } from './properties';

// 新版資產詳情的資料（#888）：中間是租賃單位與案件時間軸，右側是屬性。

const TODAY = SPEC_BASE_DATE;
const open = (email: string, code: string) => demoAssetDetail(email as never, code, TODAY)!;
const idsOnProperty = (code: string) => CASES.filter((c) => c.units.some((u) => propertyOfUnit(u) === code)).map((c) => c.code);
const timelineIds = (email: string, code: string) => open(email, code).timeline.flatMap((g) => g.entries.map((e) => e.id));
const fact = (email: string, code: string, label: string) => open(email, code).facts.find((f) => f.label === label)?.value;

describe('看得到哪些資產', () => {
  it('資產列表上每個已成立的物件，那個帳號都打得開；審核中的登錄申請與不存在的物件沒有詳情', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      for (const r of demoAssetRows(a.email, TODAY).filter((x): x is PropertyAssetRow => x.view === 'property' && x.established)) expect(open(a.email, r.id).id, `${a.email} ${r.id}`).toBe(r.id);
    }
    expect(assetDetailAccountsFor('nope')).toEqual([]);
    expect(demoAssetDetail('huang@example.com', 'RE-17', TODAY)).toBeNull();
  });

  it('帳號看不到的物件是 null：別人的物件、業者沒有案件的物件', () => {
    expect(demoAssetDetail('lin@example.com', 'RE-03', TODAY)).toBeNull();
    expect(demoAssetDetail('c.admin@example.com', 'RE-01', TODAY)).toBeNull();
    expect(demoAssetDetail('lin@example.com', 'nope', TODAY)).toBeNull();
  });
});

describe('案件時間軸', () => {
  it('順序是進行中、即將開始、已結束，每一筆有案件種類、期間、狀態，沒有內部代號以外的欄位缺漏', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      for (const row of demoAssetRows(a.email, TODAY).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established)) {
        const d = open(a.email, row.id);
        const order = ['in_progress', 'upcoming', 'ended'];
        const groups = d.timeline.map((g) => g.group);
        expect(groups, row.id).toEqual(order.filter((g) => groups.includes(g as never)));
        for (const e of d.timeline.flatMap((g) => g.entries)) {
          expect(e.caseName, e.id).toMatch(/案件$/);
          expect(e.stateLabel, e.id).not.toBe('');
          expect(e.units.length, e.id).toBeGreaterThan(0);
        }
      }
    }
  });

  it('屋主看得到自己資產上全部案件，含已結束的', () => {
    for (const [email, code] of [['lin@example.com', 'RE-01'], ['chen.ming@example.com', 'RE-03'], ['chen.ming@example.com', 'RE-05'], ['huang@example.com', 'RE-06']] as const) {
      expect(timelineIds(email, code).sort(), `${email} ${code}`).toEqual(idsOnProperty(code).sort());
    }
    expect(timelineIds('chen.ming@example.com', 'RE-03').length).toBeGreaterThan(5);
    expect(DEMO_ASSET_ACCOUNTS.some((a) => assetDetailAccountsFor('RE-03').length > 0 && demoAssetRows(a.email, TODAY).some((r) => r.id === 'RE-03') && open(a.email, 'RE-03').timeline.some((g) => g.group === 'ended'))).toBe(true);
  });

  it('業者只看得到自己主辦的案件，看不到別家業者的案件', () => {
    const forC = timelineIds('c.admin@example.com', 'RE-05');
    expect(forC.length).toBeGreaterThan(0);
    for (const id of forC) expect(CASES.find((c) => c.code === id)!.host).toBe('C');
    expect(forC.length).toBeLessThan(timelineIds('chen.ming@example.com', 'RE-05').length);
    // 屋主看得到的案件裡，有不是 C 主辦的（安家的委託管理與租賃）
    expect(timelineIds('chen.ming@example.com', 'RE-05').some((id) => CASES.find((c) => c.code === id)!.host === 'A')).toBe(true);
  });

  it('每一筆都開得到案件詳情：同一個帳號打得開', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      for (const row of demoAssetRows(a.email, TODAY).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established)) {
        for (const id of timelineIds(a.email, row.id)) expect(demoCaseDetail(a.email, id, TODAY), `${a.email} ${id}`).not.toBeNull();
      }
    }
  });

  it('一件案件有好幾個租賃單位時，寫出這件資產底下的那幾個', () => {
    const e = open('chen.ming@example.com', 'RE-03').timeline.flatMap((g) => g.entries);
    for (const x of e) {
      const c = CASES.find((k) => k.code === x.id)!;
      expect(x.units.length).toBe(c.units.filter((u) => propertyOfUnit(u) === 'RE-03').length);
    }
  });
});

describe('屬性欄', () => {
  it('出租方式取自 case-model 的推導（列表同一份結果），頁面不自己判斷', () => {
    // 好居投資整批包租：RE-10 的出租方式是包租包管
    const hao = demoAssetRows('haoju.admin@example.com', TODAY).find((r) => r.view === 'property' && r.established) as PropertyAssetRow;
    expect(fact('haoju.admin@example.com', hao.id, '出租方式')).toContain('包租包管');
    expect(fact('chen.ming@example.com', 'RE-03', '出租方式')).toBeTruthy();
    const src = readRepoFile('src/lib/demo-seed/mock-data/asset-detail.ts');
    expect(src).not.toMatch(/'letting_only'|'management_only'|'master_lease'\s*\)/);
  });

  it('有健康度、所有權人、管理方、出租方式、動產', () => {
    const labels = open('chen.ming@example.com', 'RE-03').facts.map((f) => f.label);
    for (const l of ['健康度', '所有權人', '管理方', '出租方式', '動產']) expect(labels, l).toContain(l);
  });

  it('動產是獨立的一件：只列使用中、這個組織自己的，各有持有方式；屋主與業者的動產分開', () => {
    const own = open('chen.ming@example.com', 'RE-03').movables;
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((m) => m.holding.length > 0 && m.place.length > 0)).toBe(true);
    const mine = open('d.admin@example.com', 'RE-03').movables.map((m) => m.name);
    expect(mine).toContain('雙人布沙發');
    expect(own.map((m) => m.name)).not.toContain('雙人布沙發');
    expect(mine).not.toContain('窗型冷氣');
  });

  it('公同共有（繼承）：持有方式與依據寫得出來；分別共有寫各人的應有部分', () => {
    expect(fact('chen.ming@example.com', 'RE-04', '持有方式')).toBe('公同共有（繼承）');
    expect(fact('chen.ming@example.com', 'RE-04', '依據')).toBe('繼承');
    expect(fact('chen.ming@example.com', 'RE-04', '所有權人')).toContain('陳○明');
    expect(fact('chen.ming@example.com', 'RE-03', '持有方式')).toBe('分別共有');
    expect(fact('chen.ming@example.com', 'RE-03', '所有權人')).toMatch(/陳○明 \d+\/\d+/);
  });

  it('公同共有（合夥）與信託：依據、受託人、關係人', () => {
    const partner = PROPERTIES.find((p) => (p.holding as { basis?: string } | null)?.basis === 'partnership');
    if (partner) {
      const a = DEMO_ASSET_ACCOUNTS.find((x) => assetDetailAccountsFor(partner.code).some((y) => y.email === x.email))!;
      expect(fact(a.email, partner.code, '依據')).toBe('合夥');
    }
    const trust = PROPERTIES.find((p) => p.holding?.form === 'trust')!;
    expect(fact('chang@example.com', trust.code, '持有方式')).toContain('信託');
    expect(fact('chang@example.com', trust.code, '受託人')).toContain('信託商業銀行');
    expect(fact('chang@example.com', trust.code, '關係人')).toContain('張○德');
  });

  it('持有的文字和列表同一份，由 holdingFacts 合成', () => {
    const row = demoAssetRows('chen.ming@example.com', TODAY).find((r) => r.id === 'RE-03')!;
    const facts = holdingFacts(row.holding);
    for (const f of facts) expect(open('chen.ming@example.com', 'RE-03').facts).toContainEqual(f);
  });

  it('可新增的案件和列表的「發起流動」相同，資產資訊不另外輸入', () => {
    const row = demoAssetRows('lin@example.com', TODAY).find((r) => r.id === 'RE-01') as PropertyAssetRow;
    expect(open('lin@example.com', 'RE-01').actions).toEqual(row.actions);
  });

  it('文字不出現示範資料的內部代號', () => {
    for (const a of DEMO_ASSET_ACCOUNTS) {
      for (const row of demoAssetRows(a.email, TODAY).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established)) {
        const { id: _id, ...rest } = open(a.email, row.id);
        void _id;
        const text = JSON.stringify(rest, (k, v) => (k === 'id' ? undefined : v));
        expect(text, `${a.email} ${row.id}`).not.toMatch(/\b(?:RE-\d{2}|RA-\d{2}|MV-\d{2}|[LMPSR]-\d{2}[a-z]?)\b/);
      }
    }
  });
});
