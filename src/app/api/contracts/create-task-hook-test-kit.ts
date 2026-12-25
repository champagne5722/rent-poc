import type { createMockProvider } from '@/lib/signing-module/mock-adapter';

// 在服務商建立簽署任務的期間做事：那時送簽正在處理中（#1639）。只給測試用，用法：
//   vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
//     (await import('<這個檔>')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()));
//   createTaskHook.during = async () => { ... };   // 只執行一次。丟出例外就是服務商拒絕

type CreateTask = ReturnType<typeof createMockProvider>['createTask'];

/** created、voided 是服務商建立與撤回過的任務編號，由使用的測試自己清空。 */
export const createTaskHook: { during: ((input: Parameters<CreateTask>[0]) => Promise<void>) | null; created: string[]; voided: string[] } = { during: null, created: [], voided: [] };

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
          await during?.(input);
          const task = await provider.createTask(input);
          createTaskHook.created.push(task.taskRef);
          return task;
        },
        voidTask: async (taskRef: string) => {
          await provider.voidTask(taskRef);
          createTaskHook.voided.push(taskRef);
        },
      };
    },
  };
}
