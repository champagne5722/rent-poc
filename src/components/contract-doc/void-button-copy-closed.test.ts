// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import CaseMainActions from '@/components/case-detail/CaseMainActions';
import ContractDocNext from './ContractDocNext';
import { contractDoc } from './test-fixtures';

// 委託結束之後，撤回的確認視窗不提複製為新草稿（#1675）。確認視窗按下之後才出現，這裡檢查兩個畫面都把判斷交給撤回按鈕；文字由 DocActionButtons.test.ts 檢查。
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock('./DocActionButtons', async (original) => ({
  ...(await original<typeof import('./DocActionButtons')>()),
  VoidButton: ({ copyClosed }: { copyClosed?: boolean }) => createElement('i', null, copyClosed ? '撤回，不能複製' : '撤回，能複製'),
}));

describe.each([
  ['委託已結束', true, '撤回，不能複製'],
  ['委託有效', false, '撤回，能複製'],
])('%s', (_name, copyClosed, expected) => {
  it('合約頁', () => {
    expect(renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...contractDoc(), actions: ['void'], copyClosed } }))).toContain(expected);
  });
  it('案件詳情', () => {
    expect(renderToStaticMarkup(createElement(CaseMainActions, { action: { contractId: 'C1', documentName: '住宅租賃契約', keys: ['void'], primary: null, copyClosed } }))).toContain(expected);
  });
});
