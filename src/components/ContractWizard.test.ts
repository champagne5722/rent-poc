// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SignatureChecklist } from '@/components/ContractWizard';
import { partyLabels, type ContractType } from '@/lib/labels';
import type { ContractFields, SignatureField } from '@/lib/types';

// 建約 wizard 第③步的簽署區檢核用法定稱謂（MIL-204 畫面段），沒有「甲方」「乙方」。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

const box = (signer: SignatureField['signer'], slot?: string): SignatureField => ({
  id: `sf-${signer}-${slot ?? 'none'}`,
  signer,
  ...(slot ? { slot } : {}),
  page: 0,
  x: 0.1,
  y: 0.1,
  w: 0.2,
  h: 0.05,
});

function render(
  contractType: ContractType,
  signatureFields: SignatureField[],
  routing?: Record<string, unknown>,
): string {
  const fields = (routing ? { routing } : {}) as unknown as ContractFields;
  return renderToStaticMarkup(
    createElement(SignatureChecklist, {
      fields,
      signatureFields,
      labels: partyLabels(contractType),
      contractType,
      withDetail: true,
    }),
  );
}

describe('SignatureChecklist 的法定稱謂（MIL-204）', () => {
  const cases: Array<[ContractType, string, string]> = [
    ['lease', '出租人', '承租人'],
    ['management', '委託人', '受託人'],
    ['master_lease', '出租人', '包租業'],
    ['sublease', '包租業', '承租人'],
  ];

  it.each(cases)('%s：兩方簽名框用 %s 與 %s，標籤也不出現甲方、乙方', (type, partyA, partyB) => {
    const html = render(type, [box('party_a'), box('party_b'), box('party_b')]);
    expect(html).toContain(`${partyA}簽名框 1 個`);
    expect(html).toContain(`${partyB}簽名框 2 個`);
    expect(html).toContain(`${partyA}・第 1 頁`);
    expect(html).toContain(`${partyB}・第 1 頁`);
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('有執業人員的簽署序列：每個席位用法定稱謂，執業人員附法定稱謂', () => {
    const routing = { businessType: 'master_lease', lesseeIsMasterLessor: false, brokerMediated: false };
    const html = render('lease', [box('party_b')], routing);
    expect(html).toContain('承租人簽名框 1 個');
    expect(html).toContain('出租人簽名框 0 個');
    expect(html).toContain('執業人員（租賃住宅管理人員）簽名框 0 個');
    expect(html).not.toMatch(/甲方|乙方/);
  });
});
