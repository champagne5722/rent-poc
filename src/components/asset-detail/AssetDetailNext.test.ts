// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildLiveAssetDetail } from '@/lib/asset-detail/live';
import type { AssetDetailView } from '@/lib/asset-detail/view';
import { NAV_LABEL } from '@/lib/nav/labels';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import AssetDetailNext, { type AssetDetailTab } from './AssetDetailNext';
import { assetDetail, assetDetailForHost, CASES_ON_PROPERTY, COMMON, JOINT_INHERITED, TODAY, TRUST } from './test-fixtures';

// 新版資產詳情的畫面（#888）。資料在 src/lib/asset-detail 的測試（組裝用 live.test.ts，讀資料庫用 load.test.ts），這裡檢查畫面有沒有把它們寫出來。
// 畫面用的資料是測試自己的（test-fixtures.ts，#986），不讀示範資料。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const render = (detail: AssetDetailView = assetDetail(), tab: AssetDetailTab = 'units') => renderToStaticMarkup(createElement(AssetDetailNext, { detail, tab }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('新版資產詳情', () => {
  describe('刊登區（#965）', () => {
    const live = (listing: unknown) => {
      const detail = { ...assetDetail(), listing } as never;
      return renderToStaticMarkup(createElement(AssetDetailNext, { detail }));
    };
    const VIEW = { propertyId: 'P1', listing: null, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null, place: { area: null, suggestion: null } };

    it('有刊登資料的資產有刊登區，放在租賃單位分頁；沒有刊登資料時沒有這一區', () => {
      const html = live(VIEW);
      expect(html).toContain('aria-label="刊登"');
      expect(text(html)).toContain('建立刊登');
      expect(html.indexOf('aria-label="刊登"')).toBeGreaterThan(html.indexOf('aria-label="租賃單位"'));
      expect(render()).not.toContain('aria-label="刊登"');
    });

    it('不得刊登的單位寫原因，沒有建立按鈕', () => {
      const html = live({ ...VIEW, canEdit: false, canPublish: false, blockedReason: '物件已封存，不能刊登' });
      expect(text(html)).toContain('物件已封存，不能刊登');
      expect(html).not.toContain('建立刊登');
    });
  });

  it('麵包屑是選單名稱，標題是地址；不標示範資料，沒有示範帳號切換與 ?account=（#981）', () => {
    const html = render();
    expect(html).toMatch(new RegExp(`<a[^>]*href="/properties"[^>]*>${NAV_LABEL.properties}</a>`));
    expect(html).toContain('>臺北市大安區和平東路二段 18 號 5 樓</h1>');
    expect(text(html)).not.toContain('|示範資料|');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toMatch(/account=/);
  });

  it('右側屬性欄有健康度、所有權人、管理方、出租方式、動產', () => {
    const html = render();
    const aside = text(html.slice(html.indexOf('<aside')));
    for (const label of ['健康度', '所有權人', '管理方', '出租方式', '動產']) expect(aside, label).toContain(`|${label}|`);
  });

  it('信託與公同共有：持有方式與依據寫在屬性欄', () => {
    const trust = text(render(assetDetail({ holding: TRUST })));
    expect(trust).toContain('|信託（受託人');
    expect(trust).toContain('|受託人|');
    expect(trust).toContain('|關係人|');
    const joint = text(render(assetDetail({ holding: JOINT_INHERITED })));
    expect(joint).toContain('|公同共有（繼承）|');
    expect(joint).toContain('|依據|');
    expect(joint).toContain('|繼承|');
  });

  it('沒有泛稱的「新增案件」按鈕與只說明不寫入的對話框：入口是各案件種類的動作（#981）', () => {
    const html = render();
    expect(html).not.toContain('新增案件');
    expect(html).not.toContain('不會寫入任何東西');
  });

  it('預設開「租賃單位」分頁：每個租賃單位寫流動狀況、出租方式與案件', () => {
    const t = text(render());
    expect(t).toContain('|租賃單位|');
    expect(t).toContain('|出租方式|');
    expect(t).toMatch(/出租中|招租中|閒置/);
  });

  it('「案件」分頁：時間軸依進行中、即將開始、已結束排，每一筆寫案件種類、狀態、期間，點了開到案件詳情', () => {
    const html = render(assetDetail(), 'cases');
    const t = text(html);
    const at = ['進行中', '即將開始', '已結束'].map((g) => t.indexOf(`|${g}|`)).filter((i) => i > -1);
    expect(at.length).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const detail = assetDetail();
    expect(detail.timeline.flatMap((g) => g.entries).map((e) => e.id).sort()).toEqual(CASES_ON_PROPERTY.map((c) => c.id).sort());
    for (const e of detail.timeline.flatMap((g) => g.entries)) {
      expect(html, e.id).toMatch(new RegExp(`<a[^>]*href="/cases/${e.id}"`));
      expect(t).toContain(`|${e.caseName}|`);
      expect(t).toContain(e.stateLabel);
    }
    expect(t).toContain('主辦：');
  });

  it('案件分頁的標題與筆數：進行中的組在已結束之前', () => {
    const t = text(render(assetDetail(), 'cases'));
    expect(t.indexOf('|進行中|')).toBeLessThan(t.indexOf('|已結束|') === -1 ? Infinity : t.indexOf('|已結束|'));
  });

  it('業者看不到別家業者的案件：畫面上沒有別家的主辦組織', () => {
    // 資料庫的讀取政策只給業者自己主辦的案件（load.test.ts 用種子資料庫檢查）；畫面只寫讀到的案件
    const t = text(render(assetDetailForHost('大城不動產經紀股份有限公司'), 'cases'));
    expect(t).not.toContain('安家租賃管理');
    expect(t).toContain('大城不動產經紀');
  });

  it('合約送簽之後不得改寫、退回草稿或刪除：這一頁沒有這些動作', () => {
    const FORBIDDEN = /編輯|修改|改寫|退回草稿|刪除|撤回/;
    for (const detail of [assetDetail({ holding: COMMON }), assetDetail()]) {
      for (const tab of ['units', 'cases'] as const) {
        const html = render(detail, tab);
        const controls = (html.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join('');
        expect(text(controls)).not.toMatch(FORBIDDEN);
        expect(html).not.toMatch(/href="[^"]*\/edit/);
      }
    }
  });

  it('不用 antd，也不在畫面判斷出租方式、流動狀況與時間軸分組', () => {
    const src = readRepoFile('src/components/asset-detail/AssetDetailNext.tsx');
    expect(src).not.toMatch(/from '(antd|@ant-design)/);
    expect(src).not.toMatch(/caseModel|deriveOwnerUnitView|deriveFlowStatus|timelineGroupOf|groupTimeline/);
  });
});

describe('新版資產詳情（資料庫版）', () => {
  const detail = buildLiveAssetDetail(
    {
      id: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      address: '臺北市大安區和平東路二段 18 號 5 樓',
      type: '整層住家',
      size: 25,
      units: [{ rentalUnitId: 'U0', suffix: '0000', label: null }],
      cases: [{ id: '01JCASE000000000000000000A', caseKind: 'management', state: 'active', businessType: null, hostOrgName: '安家租賃', termStart: '2026-01-01', termEnd: '2026-12-31', rentalUnitIds: ['U0'] }],
      publicListingUnitIds: new Set(),
      holding: { form: 'sole', text: '單獨所有', lines: [{ label: '所有權人', value: '林○○' }] },
      movables: [],
      availableKinds: ['lease'],
    },
    TODAY,
  );
  const live = (tab: AssetDetailTab = 'units') => renderToStaticMarkup(createElement(AssetDetailNext, { detail, tab }));

  it('不標示範資料、沒有示範帳號的切換，連結不帶 account', () => {
    const html = live('cases');
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).toMatch(new RegExp(`<a[^>]*href="/properties"[^>]*>${NAV_LABEL.properties}</a>`));
    expect(html).toContain('href="/cases/01JCASE000000000000000000A"');
    expect(html).not.toMatch(/account=/);
  });

  it('標題是地址，屬性欄與時間軸照資料庫的資料寫', () => {
    const html = live('cases');
    expect(html).toContain('>臺北市大安區和平東路二段 18 號 5 樓</h1>');
    const t = text(html);
    expect(t).toContain('|管理方|');
    expect(t).toContain('安家租賃（委託管理案件）');
    expect(t).toContain('主辦：安家租賃');
  });

  it('能新增的案件收進「發起流動」選單，和資產列表同一個名稱；沒有舊版物件頁（#946、#1216）', () => {
    const html = live();
    expect(text(html)).toContain('發起流動');
    expect(html).not.toContain('舊版物件頁');
    // 選單收起來時不直接顯示各案件的按鈕，只有一顆動作
    expect(text(html)).not.toContain('新增租賃案件');
    const none = { ...detail, actions: [] } as never;
    expect(text(renderToStaticMarkup(createElement(AssetDetailNext, { detail: none })))).not.toContain('發起流動');
    const src = readRepoFile('src/components/asset-detail/AssetDetailNext.tsx');
    expect(src).toContain('<DropdownMenuItem');
    expect(src).toContain('{a.label}');
  });

  it('包租與轉租（#947）：選單的每個項目開對話框時帶入案件種類', () => {
    const src = readRepoFile('src/components/asset-detail/AssetDetailNext.tsx');
    expect(src).toContain('initialKind={creating.kind}');
    expect(src).toContain('initialRequestId');
  });
});

// 待轉租（#1323）：資產詳情的租賃單位列，包租業者看到待轉租，屋主看到出租中。
describe('待轉租的畫面（#1323）', () => {
  const base = {
    id: '01JABCDEFGHJKMNPQRSTVWXYZ1',
    address: '臺北市大安區測試路 1 號',
    type: '整層住家',
    size: 25,
    units: [{ rentalUnitId: 'U0', suffix: '0000', label: null }],
    cases: [{ id: 'M1', caseKind: 'master_lease' as const, state: 'active' as const, businessType: null, hostOrgName: '範例包租公司', termStart: '2026-01-01', termEnd: '2028-12-31', rentalUnitIds: ['U0'], hostOrgId: 'ORG-OP' }],
    publicListingUnitIds: new Set<string>(),
    holding: null,
    movables: [],
    availableKinds: [] as const,
  };
  const detailFor = (orgId: string, owned: boolean) => buildLiveAssetDetail({ ...base, viewer: { orgId, owned } }, TODAY);
  const html = (orgId: string, owned: boolean) => text(renderToStaticMarkup(createElement(AssetDetailNext, { detail: detailFor(orgId, owned), tab: 'units' })));

  it('包租業者看到待轉租，屋主看到出租中而且畫面沒有待轉租', () => {
    expect(html('ORG-OP', false)).toContain('|待轉租|');
    const owner = html('ORG-OWNER', true);
    expect(owner).toContain('|出租中|');
    expect(owner).not.toContain('待轉租');
  });
});
