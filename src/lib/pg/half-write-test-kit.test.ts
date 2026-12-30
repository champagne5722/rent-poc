import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as health } from '@/app/api/health/route';
import { jsonError, jsonOk } from '../http';
import { withTx, withTxCommitIf } from './database';
import { auditedLabelOf, auditedRoute, HalfWriteError, takeLateHalfWrites } from './half-write-test-kit';
import { setupRouteDb, type RouteDb } from './route-test-kit';
import { keepWrites } from './tx-refusal';
import { newUlid } from './ulid';
import { keepTxWrites } from './with-tx';

// 自動檢查自己的測試（#1720）：被拒絕的請求留下寫入時，它必須真的讓測試失敗。
// 檢查沒作用時不會有任何錯誤訊息，所以這裡逐一確認：該擋的擋、不該擋的不擋、外掛真的包到 route。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const orgCtx = () => ({ kind: 'org', orgId: kit.orgA }) as const;
const note = (tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }, title: string) =>
  tx.query(`INSERT INTO org.notifications (id, org_id, kind, title, body) VALUES ($1, $2, 'request.ended', $3, '')`, [newUlid(), kit.orgA, title]);
const titles = () => withTx(orgCtx(), async (tx) => (await tx.query<{ title: string }>(`SELECT title FROM org.notifications ORDER BY title`)).rows.map((r) => r.title));

describe('auditedRoute：回應 400 以上卻有交易提交了寫入', () => {
  it('結果不是 Response 的交易照樣提交，交易外才轉成 409：測試失敗，訊息列出寫了哪張表', async () => {
    const route = auditedRoute(async () => {
      const result = await withTx(orgCtx(), async (tx) => {
        await note(tx, 'half');
        return { ok: false as const };
      });
      return result.ok ? jsonOk({ data: null }) : jsonError(409, '被拒絕');
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(HalfWriteError);
    await expect(route()).rejects.toThrow(/POST \/api\/x 回應 409.*\n.*org\.notifications 1 列/);
  });

  it('前一個交易已經提交，後面的步驟才失敗：測試失敗', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), (tx) => note(tx, 'first'));
      return jsonError(502, '外部服務失敗');
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(/回應 502/);
  });

  it('withTxCommitIf：結果不算成功時回滾，不留寫入，檢查通過', async () => {
    const route = auditedRoute(async () => {
      const result = await withTxCommitIf(
        orgCtx(),
        async (tx) => {
          await note(tx, 'half');
          return { ok: false as const };
        },
        (r) => r.ok,
      );
      return result.ok ? jsonOk({ data: null }) : jsonError(409, '被拒絕');
    }, 'POST /api/x');
    expect((await route()).status).toBe(409);
    expect(await titles()).toEqual([]);
  });

  it('交易內回傳 4xx：骨架已經回滾，檢查通過', async () => {
    const route = auditedRoute(
      () =>
        withTx(orgCtx(), async (tx) => {
          await note(tx, 'half');
          return jsonError(409, '被拒絕');
        }),
      'POST /api/x',
    );
    expect((await route()).status).toBe(409);
    expect(await titles()).toEqual([]);
  });

  it('只讀的交易、成功的回應、keepWrites 標記的回應：檢查通過', async () => {
    const readThenRefuse = auditedRoute(async () => {
      await withTx(orgCtx(), (tx) => tx.query('SELECT 1 FROM org.notifications'));
      return jsonError(404, '不存在');
    }, 'GET /api/x');
    expect((await readThenRefuse()).status).toBe(404);

    const writeThenOk = auditedRoute(async () => {
      await withTx(orgCtx(), (tx) => note(tx, 'ok'));
      return jsonOk({ data: null });
    }, 'POST /api/x');
    expect((await writeThenOk()).status).toBe(200);

    const kept = auditedRoute(async () => {
      await withTx(orgCtx(), (tx) => note(tx, 'kept'));
      return keepWrites(jsonError(401, '驗證碼錯誤'), '測試：錯誤次數要記下來');
    }, 'POST /api/x');
    expect((await kept()).status).toBe(401);
    expect(await titles()).toEqual(['kept', 'ok']);
  });

  it('keepTxWrites 只放行列出的表：沒列到的表照樣算留下', async () => {
    const declared = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await note(tx, 'declared');
        keepTxWrites('測試：這張表的寫入不屬於被拒絕的操作', ['org.notifications']);
      });
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    expect((await declared()).status).toBe(409);
    expect(await titles()).toEqual(['declared']);

    const otherTable = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await note(tx, 'leftover');
        keepTxWrites('測試：只聲明稽核事件', ['audit.events']);
      });
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    await expect(otherTable()).rejects.toThrow(/org\.notifications 1 列/);
  });

  it('keepTxWrites 必須有理由與表名', async () => {
    expect(() => keepTxWrites(' ', ['org.notifications'])).toThrow(/理由/);
    expect(() => keepTxWrites('測試', [])).toThrow(/表/);
    expect(() => keepTxWrites('測試', ['notifications'])).toThrow(/表/);
  });

  it('收回到 savepoint 的寫入不算留下', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'undone');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
      });
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    expect((await route()).status).toBe(409);
    expect(await titles()).toEqual([]);
  });

  it('savepoint 裡的語句出錯、交易在失敗狀態時收回：檢查不多查任何東西，交易照常繼續', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await tx.query('SAVEPOINT attempt');
        await expect(tx.query('SELECT * FROM org.no_such_table')).rejects.toThrow(/no_such_table/);
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
        await tx.query('SELECT 1');
      });
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    expect((await route()).status).toBe(409);
  });

  // 盲審必改 3（PR #1740）：巢狀與重複收回時，同一段寫入被扣兩次，留下的寫入反而漏報
  describe('收回到 savepoint 的各種寫法：留下的寫入都要算到', () => {
    const refuseAfter = (body: (tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<void>) =>
      auditedRoute(async () => {
        await withTx(orgCtx(), body);
        return jsonError(409, '被拒絕');
      }, 'POST /api/x');

    it('巢狀：先寫一列，建外、內兩個 savepoint，內層寫第二列，依序收回內層與外層：第一列留下，要報錯', async () => {
      const route = refuseAfter(async (tx) => {
        await note(tx, 'kept');
        await tx.query('SAVEPOINT outer_sp');
        await tx.query('SAVEPOINT inner_sp');
        await note(tx, 'inner');
        await tx.query('ROLLBACK TO SAVEPOINT inner_sp');
        await tx.query('ROLLBACK TO SAVEPOINT outer_sp');
      });
      await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
      expect(await titles()).toEqual(['kept']);
    });

    it('同一個 savepoint 重複收回：之前留下的仍然算', async () => {
      const route = refuseAfter(async (tx) => {
        await note(tx, 'kept');
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'first try');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
        await note(tx, 'second try');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
      });
      await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
      expect(await titles()).toEqual(['kept']);
    });

    it('收回之後又寫：後來寫的算留下', async () => {
      const route = refuseAfter(async (tx) => {
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'undone');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
        await note(tx, 'after');
      });
      await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
      expect(await titles()).toEqual(['after']);
    });

    it('內層 RELEASE 之後收回外層：內外層寫的都不算留下', async () => {
      const route = refuseAfter(async (tx) => {
        await tx.query('SAVEPOINT outer_sp');
        await note(tx, 'outer');
        await tx.query('SAVEPOINT inner_sp');
        await note(tx, 'inner');
        await tx.query('RELEASE SAVEPOINT inner_sp');
        await tx.query('ROLLBACK TO SAVEPOINT outer_sp');
      });
      expect((await route()).status).toBe(409);
      expect(await titles()).toEqual([]);
    });

    it('內層收回、外層 RELEASE：外層寫的算留下，內層的不算', async () => {
      const route = refuseAfter(async (tx) => {
        await tx.query('SAVEPOINT outer_sp');
        await note(tx, 'outer');
        await tx.query('SAVEPOINT inner_sp');
        await note(tx, 'inner');
        await note(tx, 'inner 2');
        await tx.query('ROLLBACK TO SAVEPOINT inner_sp');
        await tx.query('RELEASE SAVEPOINT outer_sp');
      });
      await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
      expect(await titles()).toEqual(['outer']);
    });

    it('同名的 savepoint 建兩次：收回到後建的那一個，之前寫的算留下', async () => {
      const route = refuseAfter(async (tx) => {
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'kept');
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'undone');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
      });
      await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
      expect(await titles()).toEqual(['kept']);
    });

    it('收回到不認得的名稱（大小寫、加引號、省略 SAVEPOINT 這個字）：照樣認得', async () => {
      const route = refuseAfter(async (tx) => {
        await tx.query('savepoint "Attempt"');
        await note(tx, 'undone');
        await tx.query('rollback to "Attempt"');
      });
      expect((await route()).status).toBe(409);
      expect(await titles()).toEqual([]);
    });
  });

  it('savepoint 之前寫的仍然算留下', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await note(tx, 'before');
        await tx.query('SAVEPOINT attempt');
        await note(tx, 'undone');
        await tx.query('ROLLBACK TO SAVEPOINT attempt');
      });
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(/org\.notifications 1 列/);
  });

  it('不在受檢的請求裡的交易不受影響（測試自己準備資料）', async () => {
    await withTx(orgCtx(), (tx) => note(tx, 'setup'));
    expect(await titles()).toEqual(['setup']);
  });
});

// 盲審必改 3（PR #1740）要求再想騙得過的寫法。每一種都真的寫出來，看檢查抓不抓得到。
describe('想騙過檢查的寫法：都要被抓到', () => {
  it('把拒絕的回應包兩層：骨架看不到、交易照樣提交，但 route 最後回 409，請求層次的檢查抓到', async () => {
    const route = auditedRoute(async () => {
      const result = await withTx(orgCtx(), async (tx) => {
        await note(tx, 'half');
        return { outcome: { response: jsonError(409, '被拒絕') } };
      });
      return result.outcome.response;
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(/回應 409.*\n.*org\.notifications 1 列/);
  });

  it('交易內回 200、交易外換成另一個 409 回應：抓到', async () => {
    const route = auditedRoute(async () => {
      const inner = await withTx(orgCtx(), async (tx) => {
        await note(tx, 'half');
        return jsonOk({ data: null });
      });
      return inner.ok ? jsonError(409, '事後才發現不行') : inner;
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(HalfWriteError);
  });

  it('前一個交易已經提交，後面丟例外而不是回應（正式環境是 500）：抓到，訊息留著原本的例外', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), (tx) => note(tx, 'first'));
      throw new Error('外部服務連不上');
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(/POST \/api\/x 丟出例外.*\n.*org\.notifications 1 列\n原本的例外：外部服務連不上/);
  });

  it('丟例外但沒有留下寫入：原本的例外原樣丟出，不換成 HalfWriteError', async () => {
    const route = auditedRoute(async () => {
      await withTx(orgCtx(), async (tx) => {
        await note(tx, 'rolled back');
        throw new Error('交易內丟的例外');
      }).catch(() => undefined);
      throw new TypeError('沒有寫入的例外');
    }, 'POST /api/x');
    await expect(route()).rejects.toThrow(TypeError);
    expect(await titles()).toEqual([]);
  });

  it('先回 409，寫入丟在背景、回應之後才提交：當下看不到，換資料庫或收尾時報出來', async () => {
    let background: Promise<unknown> = Promise.resolve();
    const route = auditedRoute(async () => {
      background = new Promise((resolve) => setTimeout(resolve, 0)).then(() => withTx(orgCtx(), (tx) => note(tx, 'late')));
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    expect((await route()).status).toBe(409);
    await background;
    expect(takeLateHalfWrites()).toEqual(['POST /api/x 回應 409之後，才有交易提交了寫入：org.notifications 1 列']);
    // 取走之後清空：不影響下一個測試
    expect(takeLateHalfWrites()).toEqual([]);
  });

  it('成功的回應之後才提交的背景寫入不算', async () => {
    let background: Promise<unknown> = Promise.resolve();
    const route = auditedRoute(async () => {
      background = new Promise((resolve) => setTimeout(resolve, 0)).then(() => withTx(orgCtx(), (tx) => note(tx, 'late ok')));
      return jsonOk({ data: null });
    }, 'POST /api/x');
    expect((await route()).status).toBe(200);
    await background;
    expect(takeLateHalfWrites()).toEqual([]);
  });

  it('沒清掉的背景寫入：kit.reset() 讓測試失敗', async () => {
    let background: Promise<unknown> = Promise.resolve();
    const route = auditedRoute(async () => {
      background = new Promise((resolve) => setTimeout(resolve, 0)).then(() => withTx(orgCtx(), (tx) => note(tx, 'late')));
      return jsonError(409, '被拒絕');
    }, 'POST /api/x');
    await route();
    await background;
    await expect(kit.reset()).rejects.toThrow(/被拒絕的請求在回應之後才留下寫入.*\n.*POST \/api\/x 回應 409之後/);
    // 第二次 reset 正常：紀錄已經取走
    await kit.reset();
  });
});

describe('外掛真的包到 route（scripts/ci/route-audit-plugin.mjs）', () => {
  it('測試載入的 route handler 是包過的版本，標籤是方法與路徑', () => {
    expect(auditedLabelOf(health)).toBe('GET /api/health');
  });
});
