// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildLiveAssetDetail } from '@/lib/asset-detail/live';
import { demoAssetDetail } from '@/lib/demo-seed/mock-data/asset-detail';
import { NAV_LABEL } from '@/lib/nav/labels';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import AssetDetailNext, { type AssetDetailTab } from './AssetDetailNext';

// 新版資產詳情的畫面（#888）。資料在 asset-detail.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const render = (email: string, code: string, tab: AssetDetailTab = 'units') =>
  renderToStaticMarkup(createElement(AssetDetailNext, { detail: demoAssetDetail(email as never, code, TODAY)!, tab }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('新版資產詳情', () => {
  describe('刊登區（#965）', () => {
    const live = (listing: unknown) => {
      const detail = { ...demoAssetDetail('lin@example.com' as never, 'RE-01', TODAY)!, listing } as never;
      return renderToStaticMarkup(createElement(AssetDetailNext, { detail }));
    };
    const VIEW = { propertyId: 'P1', listing: null, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null, place: { area: null, suggestion: null } };

    it('資料庫的資產有刊登區，放在租賃單位分頁；示範資料不寫入，沒有這一區', () => {
      const html = live(VIEW);
      expect(html).toContain('aria-label="刊登"');
      expect(text(html)).toContain('建立刊登');
      expect(html.indexOf('aria-label="刊登"')).toBeGreaterThan(html.indexOf('aria-label="租賃單位"'));
      expect(render('lin@example.com', 'RE-01')).not.toContain('aria-label="刊登"');
    });

    it('不得刊登的單位寫原因，沒有建立按鈕', () => {
      const html = live({ ...VIEW, canEdit: false, canPublish: false, blockedReason: '物件已封存，不能刊登' });
      expect(text(html)).toContain('物件已封存，不能刊登');
      expect(html).not.toContain('建立刊登');
    });
  });

  it('麵包屑是選單名稱，標題是地址；不標示範資料，沒有示範帳號切換與 ?account=（#981）', () => {
    const html = render('lin@example.com', 'RE-01');
    expect(html).toMatch(new RegExp(`<a[^>]*href="/properties"[^>]*>${NAV_LABEL.properties}</a>`));
    expect(html).toContain('>臺北市大安區和平東路二段（示範）18 號 5 樓</h1>');
    expect(text(html)).not.toContain('|示範資料|');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toMatch(/account=/);
  });

  it('右側屬性欄有健康度、所有權人、管理方、出租方式、動產', () => {
    const html = render('lin@example.com', 'RE-01');
    const aside = text(html.slice(html.indexOf('<aside')));
    for (const label of ['健康度', '所有權人', '管理方', '出租方式', '動產']) expect(aside, label).toContain(`|${label}|`);
  });

  it('信託與公同共有：持有方式與依據寫在屬性欄', () => {
    const trust = text(render('chang@example.com', 'RE-09'));
    expect(trust).toContain('|信託（受託人');
    expect(trust).toContain('|受託人|');
    expect(trust).toContain('|關係人|');
    const joint = text(render('chen.ming@example.com', 'RE-04'));
    expect(joint).toContain('|公同共有（繼承）|');
    expect(joint).toContain('|依據|');
    expect(joint).toContain('|繼承|');
  });

  it('示範資料的畫面也沒有「新增案件」與只說明不寫入的對話框：建立入口接回前，示範站與正式站相同（#981）', () => {
    const html = render('lin@example.com', 'RE-01');
    expect(html).not.toContain('新增案件');
    expect(html).not.toContain('不會寫入任何東西');
  });

  it('預設開「租賃單位」分頁：每個租賃單位寫流動狀況、出租方式與案件', () => {
    const t = text(render('chen.ming@example.com', 'RE-05'));
    expect(t).toContain('|租賃單位|');
    expect(t).toContain('|出租方式|');
    expect(t).toMatch(/出租中|招租中|閒置/);
  });

  it('「案件」分頁：時間軸依進行中、即將開始、已結束排，每一筆寫案件種類、狀態、期間，點了開到案件詳情', () => {
    const html = render('chen.ming@example.com', 'RE-05', 'cases');
    const t = text(html);
    const at = ['進行中', '即將開始', '已結束'].map((g) => t.indexOf(`|${g}|`)).filter((i) => i > -1);
    expect(at.length).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    const detail = demoAssetDetail('chen.ming@example.com', 'RE-05', TODAY)!;
    for (const e of detail.timeline.flatMap((g) => g.entries)) {
      expect(html, e.id).toMatch(new RegExp(`<a[^>]*href="/cases/${e.id}"`));
      expect(t).toContain(`|${e.caseName}|`);
      expect(t).toContain(e.stateLabel);
    }
    expect(t).toContain('主辦：');
  });

  it('案件分頁的標題與筆數：進行中的組在已結束之前', () => {
    const t = text(render('lin@example.com', 'RE-01', 'cases'));
    expect(t.indexOf('|進行中|')).toBeLessThan(t.indexOf('|已結束|') === -1 ? Infinity : t.indexOf('|已結束|'));
  });

  it('業者看不到別家業者的案件：畫面上沒有別家的主辦組織', () => {
    const t = text(render('c.admin@example.com', 'RE-05', 'cases'));
    expect(t).not.toContain('安家租賃管理');
    expect(t).toContain('大城不動產經紀');
  });

  it('合約送簽之後不得改寫、退回草稿或刪除：這一頁沒有這些動作', () => {
    const FORBIDDEN = /編輯|修改|改寫|退回草稿|刪除|撤回/;
    for (const [email, code] of [['chen.ming@example.com', 'RE-03'], ['lin@example.com', 'RE-01']] as const) {
      for (const tab of ['units', 'cases'] as const) {
        const html = render(email, code, tab);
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

  it('有「新增租賃案件」動作，沒有舊版物件頁（#946）；五種案件都有建立入口（#948）', () => {
    const html = live();
    expect(text(html)).toContain('新增租賃案件');
    expect(html).not.toContain('舊版物件頁');
    const other = { ...detail, actions: [{ kind: 'management', label: '新增委託管理案件' }, { kind: 'letting_mandate', label: '新增委託租賃案件' }] } as never;
    const otherText = text(renderToStaticMarkup(createElement(AssetDetailNext, { detail: other })));
    expect(otherText).toContain('新增委託管理案件');
    expect(otherText).toContain('新增委託租賃案件');
  });

  it('包租與轉租（#947）：各有自己的動作，開對話框時帶入案件種類', () => {
    const more = { ...detail, actions: [{ kind: 'lease', label: '新增租賃案件' }, { kind: 'master_lease', label: '新增包租案件' }, { kind: 'sublease', label: '新增轉租案件' }] } as never;
    const t = text(renderToStaticMarkup(createElement(AssetDetailNext, { detail: more })));
    for (const label of ['新增租賃案件', '新增包租案件', '新增轉租案件']) expect(t).toContain(label);
    const src = readRepoFile('src/components/asset-detail/AssetDetailNext.tsx');
    expect(src).toContain('initialKind={creating.kind}');
    expect(src).toContain('initialRequestId');
  });
});
