// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PractitionerAssignmentPanel from '@/components/PractitionerAssignmentPanel';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import type { ContractType } from '@/lib/labels';

// 執業人員指派區的標示用法定稱謂（MIL-204 畫面段）：當事人簽署人的欄名與兼任提示不出現「甲方」「乙方」。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

const options = (partyRole: 'party_a' | 'party_b'): SeatOptions => ({
  available: true,
  registryKind: 'live',
  seats: [
    {
      ruleId: 'seat-1',
      label: '執業人員（租賃住宅管理人員）',
      partyRole,
      licenseKind: 'management',
      entities: [],
    },
  ],
});

function render(contractType: ContractType, partyRole: 'party_a' | 'party_b', merged = false): string {
  return renderToStaticMarkup(
    createElement(PractitionerAssignmentPanel, {
      contractType,
      options: options(partyRole),
      assignments: [],
      onChange: () => undefined,
      onPartySigner: () => undefined,
      merges: merged
        ? [{ practitionerRuleId: 'seat-1', partyRuleId: 'party', partyRole, name: '林管理' }]
        : [],
    }),
  );
}

describe('PractitionerAssignmentPanel 的法定稱謂（MIL-204）', () => {
  it('委託管理合約：受託人的當事人簽署人', () => {
    const html = render('management', 'party_b');
    expect(html).toContain('受託人的當事人簽署人');
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('包租合約：包租業的當事人簽署人', () => {
    const html = render('master_lease', 'party_b');
    expect(html).toContain('包租業的當事人簽署人');
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('轉租合約：包租業在甲方位置，標示仍是包租業', () => {
    const html = render('sublease', 'party_a');
    expect(html).toContain('包租業的當事人簽署人');
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('租賃合約：出租人的當事人簽署人', () => {
    const html = render('lease', 'party_a');
    expect(html).toContain('出租人的當事人簽署人');
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('兼任提示用法定稱謂與「執業人員」', () => {
    const html = render('management', 'party_b', true);
    expect(html).toContain('林管理同時是受託人的當事人簽署人與執業人員');
    expect(html).not.toMatch(/甲方|乙方/);
  });
});

// #983：畫面不依環境不同。人選是不是假資料由後端處理（正式金鑰下 seed 不可用，送簽被擋下），畫面不做示範專用的提示。
describe('PractitionerAssignmentPanel 在任何環境的畫面一致（#983）', () => {
  const renderWith = (opts: SeatOptions) =>
    renderToStaticMarkup(
      createElement(PractitionerAssignmentPanel, {
        contractType: 'management',
        options: opts,
        assignments: [],
        onChange: () => undefined,
        onPartySigner: () => undefined,
      }),
    );

  it('人選來源是 seed 時沒有「示範用假資料」「mock 與 sandbox」的提示，畫面與 live 相同', () => {
    const seed = renderWith({ ...(options('party_b') as Extract<SeatOptions, { available: true }>), registryKind: 'seed' });
    expect(seed).not.toMatch(/示範用假資料|mock|sandbox/i);
    expect(seed).toBe(renderWith(options('party_b')));
  });

  it('登錄資料不可用時，用正式的錯誤提示寫後端給的原因', () => {
    const html = renderWith({ available: false, reason: '登錄資料來源不可用' });
    expect(html).toContain('目前無法指派執業人員');
    expect(html).toContain('登錄資料來源不可用');
  });
});
