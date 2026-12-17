// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ulidOf } from '@/lib/test-ids';
import type { Contract } from '@/lib/types';
import Workbench from './Workbench';

// 首頁的時間（#871）。Node 26 在日期與時間之間放 U+2009，瀏覽器放半形空白，直接印出 Intl 的結果會讓 hydration 失敗。

const contract = {
  id: ulidOf(1),
  contract_type: 'lease',
  status: 'draft',
  fields: { landlordName: '林房東', tenantName: '王租客', propertyName: '測試物件', equipmentAnnex: [] },
  signature_fields: [],
  created_at: '2026-12-17T20:12:00.000Z',
  updated_at: null,
} as unknown as Contract;

describe('工作台', () => {
  it('日期與時間之間是半形空白，和瀏覽器的輸出相同', () => {
    const html = renderToStaticMarkup(createElement(Workbench, { contracts: [contract], progress: {}, propertyCount: 1 }));
    expect(html).toContain('12/18 04:12');
  });
});
