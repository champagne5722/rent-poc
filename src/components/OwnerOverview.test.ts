// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  deriveAttention,
  deriveOverview,
  type LeaseCaseFact,
  type OverviewFacts,
  type OverviewRequestStatus,
  type PracticeEntityFact,
  type RequestFact,
  type UnitFact,
} from '@/lib/owner-overview';
import {
  CO_OWNED_LABEL,
  CO_OWNED_NOTE,
  EMPTY_OVERVIEW_TITLE,
  NO_DATA_LABEL,
  NO_OWN_CASE_LABEL,
  NO_OWN_CASE_STAT_LABEL,
  NO_REQUEST_LABEL,
} from '@/lib/owner-overview-messages';
import OwnerOverview from './OwnerOverview';

// 屋主資產總覽的畫面（MIL-99 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字與連結。
// antd 的表格在伺服器端同時輸出表格與窄螢幕的卡片，所以每個文字至少出現一次即可。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/owner',
}));

const TODAY = '2026-11-29';
const OWNER_ORG = 'org-owner';

const PM: PracticeEntityFact = { id: 'pe-pm', legalTitle: '租賃住宅代管業者', name: '甲山租賃管理股份有限公司', status: 'verified' };

function unit(unitId: string, o: Partial<UnitFact> = {}): UnitFact {
  return { unitId, address: `台北市測試路 ${unitId} 號`, unitLabel: '整戶', mergedInto: null, authority: 'verified', openRepairs: null, ...o };
}

function lease(caseId: string, unitId: string, o: Partial<LeaseCaseFact> = {}): LeaseCaseFact {
  return {
    caseId,
    orgId: OWNER_ORG,
    unitId,
    caseKind: 'lease',
    businessType: 'self_managed',
    state: 'active',
    managerId: null,
    contractId: null,
    leaseEnd: '2027-12-31',
    awaitingSigner: null,
    receivableThisMonth: 0,
    receivedThisMonth: 0,
    overdue: 0,
    depositExpected: 0,
    depositBalance: 0,
    depositHolder: null,
    lastPostedAt: null,
    collectedFundsOverdueDays: 0,
    moveOutInspectedOn: null,
    ...o,
  };
}

function request(requestId: string, unitId: string, status: OverviewRequestStatus, o: Partial<RequestFact> = {}): RequestFact {
  return { requestId, kind: 'management', status, practiceId: PM.id, practiceName: PM.name, unitIds: [unitId], createdAt: '2026-11-20T00:00:00.000Z', ...o };
}

function facts(o: Partial<OverviewFacts> = {}): OverviewFacts {
  const units = o.units ?? [];
  return {
    ownerOrgId: OWNER_ORG,
    finance: 'unavailable',
    units,
    ownerOrgUnitIds: units.map((u) => u.unitId),
    leaseCases: [],
    mandateCases: [],
    practiceEntities: [PM],
    requests: [],
    asOf: '2026-11-29T09:00:00+08:00',
    ...o,
  };
}

function render(f: OverviewFacts): string {
  const { summary, rows } = deriveOverview(f, TODAY);
  return renderToStaticMarkup(createElement(OwnerOverview, { summary, rows, attention: deriveAttention(rows, TODAY), asOfLabel: '2026-11-29 09:00' }));
}

describe('有自己的案件', () => {
  it('單位連到屋主的案件頁，業者的案件也一樣', () => {
    const html = render(
      facts({
        units: [unit('U1'), unit('U2')],
        leaseCases: [lease('C1', 'U1'), lease('C2', 'U2', { orgId: 'org-pm', businessType: 'managed', managerId: PM.id })],
        practiceEntities: [PM],
      }),
    );
    expect(html).toContain('href="/owner/cases/C1"');
    expect(html).toContain('href="/owner/cases/C2"');
    expect(html).not.toContain('/contracts/');
    expect(html).toContain('出租中');
  });

  it('需要注意清單的連結是「查看案件」，名稱帶單位', () => {
    const html = render(facts({ units: [unit('U1')], leaseCases: [lease('C1', 'U1', { leaseEnd: '2026-12-15' })] }));
    expect(html).toContain('>查看案件<');
    expect(html).toContain('aria-label="查看案件：台北市測試路 U1 號，整戶"');
    expect(html).not.toContain('查看合約');
  });
});

describe('沒有自己的案件', () => {
  const html = render(facts({ units: [unit('U1')] }));

  it('單位寫「沒有你的案件」，統計寫「無案件」，不出現「空置」', () => {
    expect(html).toContain(NO_OWN_CASE_LABEL);
    expect(html).toContain(NO_OWN_CASE_STAT_LABEL);
    expect(html).not.toContain('空置');
  });

  it('單位不可點，不顯示案件種類、業者與到期日', () => {
    expect(html).not.toContain('/owner/cases/');
    expect(html).not.toContain('屋主自管');
    expect(html).not.toContain('無到期日');
  });
});

describe('申請', () => {
  const STATUS_LABELS: [OverviewRequestStatus, string][] = [
    ['pending_practice', '待業者接受'],
    ['accepted', '已接受'],
    ['completed', '已完成'],
    ['declined', '未接受'],
    ['ended', '已結束'],
    ['expired', '已失效'],
  ];

  it.each(STATUS_LABELS)('%s 顯示「%s」、業者名稱，並連到屋主的申請頁', (status, label) => {
    const html = render(facts({ units: [unit('U1')], requests: [request('R1', 'U1', status)] }));
    expect(html).toContain(`>${label}<`);
    expect(html).toContain(PM.name);
    expect(html).toContain('委託管理申請');
    expect(html).toContain('href="/requests/R1"');
    expect(html).toContain('>查看申請<');
  });

  it('住宅包租申請寫種類名稱', () => {
    const html = render(facts({ units: [unit('U1')], requests: [request('R1', 'U1', 'accepted', { kind: 'master_lease' })] }));
    expect(html).toContain('住宅包租申請');
  });

  it('沒有申請的單位寫「沒有申請」，不放申請連結', () => {
    const html = render(facts({ units: [unit('U1')] }));
    expect(html).toContain(NO_REQUEST_LABEL);
    expect(html).not.toContain('/requests/');
  });

  it('申請與案件並存：申請連到申請頁，單位連到案件頁', () => {
    const html = render(facts({ units: [unit('U1')], leaseCases: [lease('C1', 'U1')], requests: [request('R1', 'U1', 'completed')] }));
    expect(html).toContain('href="/owner/cases/C1"');
    expect(html).toContain('href="/requests/R1"');
  });
});

describe('帳務欄位', () => {
  const f = (finance: OverviewFacts['finance']) =>
    facts({ finance, units: [unit('U1')], leaseCases: [lease('C1', 'U1', { receivableThisMonth: 20000, overdue: 5000 })] });

  it('沒有資料來源時整欄不出現，也不寫「尚無資料」', () => {
    const html = render(f('unavailable'));
    for (const text of ['本月入帳／應收', '押金餘額／約定', '帳務更新日', '本月應收', '已入帳', '押金餘額', NO_DATA_LABEL]) {
      expect(html).not.toContain(text);
    }
  });

  it('沒有資料來源時，篩選沒有「逾期」，需要注意清單沒有逾期項目', () => {
    const html = render(f('unavailable'));
    expect(html).not.toContain('>逾期<');
    expect(html).toContain('60 天內到期');
  });

  it('有資料來源時照原本的設計顯示', () => {
    const html = render(f('available'));
    for (const text of ['本月入帳／應收', '押金餘額／約定', '帳務更新日', '本月應收', '押金餘額']) {
      expect(html).toContain(text);
    }
    expect(html).toContain('>逾期<');
  });
});

describe('修繕欄位', () => {
  it('資料來源不存在（null）時，欄位與統計都不出現', () => {
    const html = render(facts({ units: [unit('U1', { openRepairs: null })] }));
    expect(html).not.toContain('修繕');
  });

  it('有資料時顯示欄位與統計，數字 0 照實顯示', () => {
    const html = render(facts({ units: [unit('U1', { openRepairs: 0 }), unit('U2', { openRepairs: 2 })] }));
    expect(html).toContain('>修繕<');
    expect(html).toContain('未完成修繕');
  });
});

describe('修繕欄位：部分單位沒有資料', () => {
  it('null 的格寫「—」，不寫「尚無資料」也不寫 0，其他單位的數字照實顯示', () => {
    const html = render(facts({ units: [unit('U1', { openRepairs: null }), unit('U2', { openRepairs: 3 })] }));
    expect(html).toContain('>修繕<');
    expect(html).toContain('未完成修繕');
    expect(html).toContain('>—<');
    expect(html).not.toContain(NO_DATA_LABEL);
    expect(html).toContain('>3<');
    expect(html).not.toMatch(/_num_\w+">0</);
  });
});

describe('簽署進度', () => {
  it('簽約中的列寫「等待{角色}簽署」', () => {
    const html = render(
      facts({
        units: [unit('U1'), unit('U2')],
        leaseCases: [
          lease('C1', 'U1', { state: 'signing', awaitingSigner: '承租人' }),
          lease('C2', 'U2', { state: 'signing', awaitingSigner: '包租業' }),
        ],
      }),
    );
    expect(html).toContain('等待承租人簽署');
    expect(html).toContain('等待包租業簽署');
  });

  it('不是簽約中時，即使 awaitingSigner 有值也不顯示', () => {
    const html = render(facts({ units: [unit('U1')], leaseCases: [lease('C1', 'U1', { state: 'active', awaitingSigner: '承租人' })] }));
    expect(html).not.toContain('等待');
    expect(html).not.toContain('簽署');
  });
});

describe('共有', () => {
  it('共有的物件有「共有」標示，並說明只列出自己的案件與申請', () => {
    const html = render(facts({ units: [unit('U1', { coOwned: true })] }));
    expect(html).toContain(`>${CO_OWNED_LABEL}<`);
    expect(html).toContain(CO_OWNED_NOTE);
    expect(CO_OWNED_NOTE).toBe('這裡只列出你自己的案件與申請。其他共有人的案件不會顯示。');
  });

  it('不是共有的物件沒有標示也沒有說明', () => {
    const html = render(facts({ units: [unit('U1'), unit('U2', { coOwned: false })] }));
    expect(html).not.toContain(`>${CO_OWNED_LABEL}<`);
    expect(html).not.toContain(CO_OWNED_NOTE);
  });

  it('共有的物件上沒有自己的案件時，不寫空置，也沒有任何其他人的資料', () => {
    const html = render(facts({ units: [unit('U1', { coOwned: true })] }));
    expect(html).toContain(NO_OWN_CASE_LABEL);
    expect(html).not.toContain('空置');
  });
});

describe('空狀態', () => {
  it('沒有任何物件時顯示空狀態與「登錄物件」的入口，沒有彙總與篩選', () => {
    const html = render(facts());
    expect(html).toContain(EMPTY_OVERVIEW_TITLE);
    expect(html).toContain('登錄物件');
    expect(html).toContain('href="/properties"');
    expect(html).not.toContain(NO_OWN_CASE_STAT_LABEL);
    expect(html).not.toContain('全部租賃單位');
  });
});

describe('頁首', () => {
  it('帳務沒有資料時，「資料截至」不寫金額以銀行紀錄為準', () => {
    expect(render(facts({ units: [unit('U1')] }))).not.toContain('金額以銀行紀錄為準');
    expect(render(facts({ finance: 'available', units: [unit('U1')] }))).toContain('金額以銀行紀錄為準');
  });
});
