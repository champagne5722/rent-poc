// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { KEYED_ANCHOR, ownership, propertyGroup, registration } from '@/components/registration/registration-fixtures';
import PropertyDetail from '@/components/PropertyDetail';
import PropertyPeek from '@/components/property-list/PropertyPeek';
import type { PropertyDetailData } from '@/lib/property-detail-load';
import type { Property, PropertyGroup, PropertySource } from '@/lib/types';
import CreateCaseEntry from './CreateCaseEntry';
import SourceTag from './SourceTag';

// 物件的來源標籤（MIL-210 畫面段）：物件列表的側邊詳情（物件與租賃單位，#832 起舊版的列表已移除）、物件詳情的頁首與側欄。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。標籤只寫申請的法定名稱，不寫屋主。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

const REQUEST_ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4V';
const MANAGEMENT: PropertySource = { request_id: REQUEST_ID, kind: 'management' };
const MASTER_LEASE: PropertySource = { request_id: REQUEST_ID, kind: 'master_lease' };

function sourced(id: string, source: PropertySource | null): PropertyGroup {
  const group = propertyGroup(id, 'property');
  return { ...group, source, units: group.units.map((unit) => ({ ...unit, source })) };
}

/** 物件列表點一列開的側邊詳情：物件的來源與每個租賃單位的來源、編輯、封存與建立案件都在這裡。 */
const renderList = (groups: PropertyGroup[]) =>
  groups
    .map((group) => renderToStaticMarkup(createElement(PropertyPeek, { group, showArchived: false, onEdit: () => undefined, onChanged: () => undefined })))
    .join('');

describe('SourceTag', () => {
  it('委託管理申請與住宅包租申請各有標籤，連到申請', () => {
    const management = renderToStaticMarkup(createElement(SourceTag, { source: MANAGEMENT }));
    expect(management).toContain('來自委託管理申請');
    expect(management).toContain(`href="/requests/${REQUEST_ID}"`);
    expect(renderToStaticMarkup(createElement(SourceTag, { source: MASTER_LEASE }))).toContain('來自住宅包租申請');
  });

  it('自己登錄的物件沒有標籤', () => {
    expect(renderToStaticMarkup(createElement(SourceTag, { source: null }))).toBe('');
  });

  it('標籤不寫屋主', () => {
    expect(renderToStaticMarkup(createElement(SourceTag, { source: MANAGEMENT }))).not.toContain('屋主');
  });
});

describe('物件列表的側邊詳情', () => {
  it('物件與租賃單位都有來源標籤，連到申請', () => {
    const html = renderList([sourced('P1', MANAGEMENT)]);
    expect([...html.matchAll(/來自委託管理申請/g)]).toHaveLength(2);
    expect(html).toContain(`href="/requests/${REQUEST_ID}"`);
  });

  it('有來源的租賃單位列：不顯示編輯與封存，旁邊寫原因', () => {
    const html = renderList([sourced('P1', MANAGEMENT)]);
    expect(html).toContain('這是業者因屋主的申請持有的物件，不能修改');
    expect(html).not.toContain('aria-label="編輯物件 P1"');
    expect(html).not.toContain('<span>封 存</span>');
  });

  it('自己登錄的物件仍有編輯與封存，也沒有來源標籤與說明', () => {
    const html = renderList([sourced('P2', null)]);
    expect(html).toContain('aria-label="編輯物件 P2"');
    expect(html).toContain('<span>封 存</span>');
    expect(html).not.toContain('來自');
    expect(html).not.toContain('不能修改');
  });

  it('一般的物件與有來源的物件並列時，各依自己的來源顯示', () => {
    const html = renderList([sourced('P1', MASTER_LEASE), sourced('P2', null)]);
    expect(html).toContain('來自住宅包租申請');
    // 兩個物件只有自己登錄的那一個有封存
    expect(html.match(/<span>封 存<\/span>/g)).toHaveLength(1);
  });

  it('有來源的列仍有建立案件的入口', () => {
    expect(renderList([sourced('P1', MASTER_LEASE)])).toContain('建立案件');
  });
});

describe('物件詳情', () => {
  function data(source: PropertySource | null): PropertyDetailData {
    const { step: _step, ...base } = registration('P1', 'under_review');
    void _step;
    const property: Property = {
      ...base,
      stage: 'property',
      anchor: KEYED_ANCHOR,
      verification_status: 'verified',
      source,
      unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: 'F18-P1' },
    };
    return {
      property,
      units: [],
      ownership: ownership('P1', 'under_review', { verification_status: 'verified', node_status: 'verified', messages: [], can_submit: false }),
      roster: null,
      cases: [],
      availableCaseKinds: ['master_lease'],
      hostRole: 'practice',
    listing: null,
    canManageListing: false, listingAccess: { blockedReason: null, brokers: null },
    };
  }
  const render = (source: PropertySource | null) => renderToStaticMarkup(createElement(PropertyDetail, data(source)));

  it('有來源：頁首狀態旁有標籤，側欄「物件屬性」有「來源」一列，都連到申請', () => {
    const html = render(MANAGEMENT);
    expect([...html.matchAll(/來自委託管理申請/g)].length).toBeGreaterThanOrEqual(2);
    expect(html).toContain('來源');
    expect(html).toContain(`href="/requests/${REQUEST_ID}"`);
    expect(html).not.toContain('屋主');
  });

  it('有來源：頁首不放封存，其他按鈕不受影響', () => {
    const html = render(MASTER_LEASE);
    expect(html).not.toContain('<span>封 存</span>');
    expect(html).toContain('<span>新增分租單位</span>');
  });

  it('自己登錄的物件：沒有標籤與來源列，頁首有封存', () => {
    const html = render(null);
    expect(html).not.toContain('來自');
    expect(html).toContain('<span>封 存</span>');
  });
});

describe('建立案件的入口帶來源申請', () => {
  it('包租申請的物件：選單只有一種時，按鈕直接進精靈，網址帶 request（以元件原始碼確認）', () => {
    const source = readFileSync(join(__dirname, 'CreateCaseEntry.tsx'), 'utf8');
    expect(source).toContain('newCaseHref(propertyId, kind, requestId)');
    const html = renderToStaticMarkup(createElement(CreateCaseEntry, { propertyId: 'P1', kinds: ['master_lease'], requestId: REQUEST_ID }));
    expect(html).toContain('建立包租案件');
  });

  it('物件列表與詳情把來源申請 ID 交給入口，只有包租申請的物件才帶', () => {
    const list = readFileSync(join(__dirname, '..', 'property-list', 'PropertyPeek.tsx'), 'utf8');
    const detail = readFileSync(join(__dirname, '..', 'PropertyDetail.tsx'), 'utf8');
    expect(list).toContain('masterLeaseRequestId(unit.source)');
    expect(detail).toContain('masterLeaseRequestId(property.source)');
  });

  it('建約精靈從網址讀 request，送出時帶 request_id，409 時提供回到申請', () => {
    const page = readFileSync(join(__dirname, '..', '..', 'app', 'contracts', 'new', 'page.tsx'), 'utf8');
    const wizard = readFileSync(join(__dirname, '..', '..', 'app', 'contracts', 'new', 'NewContractWizard.tsx'), 'utf8');
    // #955 起 /contracts/new 只做重新導向，不再渲染精靈；仍接受 request 參數，避免舊連結失效。
    // 精靈本體在 #903 移除，從申請建立案件由 #948 在新版接回，屆時改寫這條。
    expect(page).toContain('request?: string | string[]');
    expect(wizard).toContain('newCaseBody({ propertyId: property.id, kind, requestId })');
    expect(wizard).toContain('creationBlockedNext(json.code, property.id, requestId)');
  });
});
