import type { contractPdfRenderer } from '../contract-pdf';

// 在送簽產生 PDF 之後、寫入「送簽處理中」之前做事（#1664）。只給測試用，用法：
//   vi.mock('@/lib/contract-pdf', async (importOriginal) =>
//     (await import('<這個檔>')).withAfterRenderHook(await importOriginal<typeof import('@/lib/contract-pdf')>()));
//   afterRenderHook.run = async () => { ... };   // 只執行一次

export const afterRenderHook: { run: (() => Promise<void>) | null } = { run: null };

export function withAfterRenderHook<M extends { contractPdfRenderer: typeof contractPdfRenderer }>(real: M): M {
  return {
    ...real,
    contractPdfRenderer: (...args: Parameters<typeof contractPdfRenderer>) => {
      const found = real.contractPdfRenderer(...args);
      if (!found) return found;
      const renderWithPages: typeof found.renderWithPages = async (...input) => {
        const rendered = await found.renderWithPages(...input);
        const run = afterRenderHook.run;
        afterRenderHook.run = null;
        await run?.();
        return rendered;
      };
      return { ...found, renderWithPages };
    },
  };
}
