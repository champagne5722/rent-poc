// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import { initialDraftFields } from '@/lib/contract-draft/values';
import { NOTICE_FIELDS } from '@/lib/management-notice-fixtures';
import { defaultManagementStatusAnnex } from '@/lib/status-annex';
import type { Contract } from '@/lib/types';
import DraftFormView from './DraftFields';

// 現況確認書備註的必填提示要看得見，並用 aria-describedby 關聯到輸入框（#1313，frontend-guidance F1）。

function view(templateVersion: number, status: Record<string, 'normal' | 'defect' | 'not_applicable' | null>) {
  const annex = defaultManagementStatusAnnex();
  const statusAnnex = { ...annex, rows: annex.rows.map((row) => ({ ...row, status: status[row.id] ?? null })) };
  const contract = { id: 'C1', contract_type: 'management', status: 'draft', fields: { ...NOTICE_FIELDS, templateVersion, statusAnnex }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields: initialDraftFields(contract),
      contractType: 'management',
      missingIds: new Set<string>(),
      touchedIds: new Set<string>(),
      disabled: false,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on: null, at: null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), method: 'online', onRecord: () => undefined, onEdit: () => undefined },
    }),
  );
}

function noteTag(html: string, label: string): string {
  const m = html.match(new RegExp(`<(?:input|textarea)[^>]*aria-label="${label}的備註[^"]*"[^>]*>`));
  if (!m) throw new Error(`找不到 ${label} 的備註欄`);
  return m[0];
}
function describedHint(html: string, tag: string): string | null {
  const id = tag.match(/aria-describedby="([^"]+)"/)?.[1];
  if (!id) return null;
  return html.match(new RegExp(`<p[^>]*id="${id}"[^>]*>([^<]*)</p>`))?.[1] ?? null;
}

describe('現況確認書備註的必填提示', () => {
  it('選有瑕疵：備註旁有看得見的必填文字，輸入框用 aria-describedby 關聯', () => {
    const html = view(5, { leak: 'defect' });
    expect(describedHint(html, noteTag(html, '滲漏水'))).toContain('必填');
  });

  it('範本 v5 選「已記載」：備註旁有必填文字', () => {
    const html = view(5, { layout: 'normal' });
    expect(describedHint(html, noteTag(html, '建物型態與現況格局'))).toContain('必填');
  });

  it('備註不是必填時沒有提示也沒有 aria-describedby', () => {
    const html = view(5, { leak: 'normal', layout: 'not_applicable', parking: null });
    for (const label of ['滲漏水', '建物型態與現況格局', '車位種類、編號與權狀']) {
      expect(noteTag(html, label)).not.toContain('aria-describedby');
    }
    expect(html).not.toContain('-note-hint');
  });

  it('範本 v4 選「已記載」不必填，沒有提示', () => {
    const html = view(4, { layout: 'normal' });
    expect(noteTag(html, '建物型態與現況格局')).not.toContain('aria-describedby');
  });
});
