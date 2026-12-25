import type { createMockProvider } from '@/lib/signing-module/mock-adapter';

// 在服務商建立簽署任務的期間做事：那時送簽正在處理中（#1639）。只給測試用，用法：
//   vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
//     (await import('<這個檔>')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()));
//   createTaskHook.during = async () => { ... };   // 只執行一次。丟出例外就是服務商拒絕

export const createTaskHook: { during: (() => Promise<void>) | null } = { during: null };

export function withCreateTaskHook<M extends { createMockProvider: typeof createMockProvider }>(real: M): M {
  return {
    ...real,
    createMockProvider: (...args: Parameters<typeof createMockProvider>) => {
      const provider = real.createMockProvider(...args);
      return {
        ...provider,
        createTask: async (input: Parameters<typeof provider.createTask>[0]) => {
          const during = createTaskHook.during;
          createTaskHook.during = null;
          await during?.();
          return provider.createTask(input);
        },
      };
    },
  };
}
