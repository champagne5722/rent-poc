// 位置格局示意圖並行寫入的測試本體（#1337，migration 0520）。PGlite 與真實 PostgreSQL 跑同一組。
// 真實 PostgreSQL 才有兩條連線同時進行，PGlite 依序執行，結論相同。API 的行為在 contracts.layout-diagram.route.test.ts。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getContract } from '../contracts/repository';
import { attachLayoutDiagram, deleteDraftReleasingDiagram, releaseLayoutDiagram, type LayoutDiagramFile } from '../lease-premises/layout-diagram';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

export interface LayoutDiagramEnv {
  withTx: WithTx;
  org: string;
  close(): Promise<void>;
}

const ROUNDS = 12;

export function describeLayoutDiagram(open: () => Promise<LayoutDiagramEnv>): void {
  let env: LayoutDiagramEnv;
  beforeAll(async () => {
    env = await open();
  });
  afterAll(() => env?.close());

  const run = <T>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.org }, fn);
  const newFile = (): LayoutDiagramFile => {
    const id = newUlid();
    return { id, objectKey: `org/${env.org}/layout-diagram/${id}.jpg`, sha256: 'a'.repeat(64), width: 100, height: 80 };
  };
  const insertDiagram = (file: LayoutDiagramFile) =>
    run((tx) =>
      tx.query(`INSERT INTO org.contract_layout_diagrams (id, org_id, object_key, sha256, width, height) VALUES ($1, $2, $3, $4, $5, $6)`, [file.id, env.org, file.objectKey, file.sha256, file.width, file.height]),
    );
  const newContract = (diagramId?: string) =>
    run(async (tx) => {
      const id = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, fields) VALUES ($1, $2, $3::jsonb)`, [id, env.org, JSON.stringify(diagramId ? { layoutDiagramId: diagramId } : {})]);
      return id;
    });
  const diagramExists = async (id: string) => run(async (tx) => (await tx.query('SELECT 1 FROM org.contract_layout_diagrams WHERE id = $1', [id])).rows.length > 0);
  const referencedBy = async (contractId: string) => run(async (tx) => ((await tx.query<{ id: string | null }>(`SELECT fields ->> 'layoutDiagramId' AS id FROM org.contracts WHERE id = $1`, [contractId])).rows[0]?.id) ?? null);

  describe('位置格局示意圖的並行寫入', () => {
    it('刪圖與寫入引用同時進行：不會留下指向已刪除的圖的引用', async () => {
      for (let i = 0; i < ROUNDS; i += 1) {
        const file = newFile();
        await insertDiagram(file);
        const contractId = await newContract();
        const link = run((tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_build_object('layoutDiagramId', $2::text) WHERE id = $1`, [contractId, file.id]));
        const drop = run((tx) => releaseLayoutDiagram(tx, file.id));
        const outcomes = await Promise.allSettled([link, drop]);
        // 至少一方成功；失敗的一方只能是資料庫擋下的那兩種（23503：圖已被刪、或還有契約引用），其他例外都是測試要抓的錯
        expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true);
        for (const o of outcomes) if (o.status === 'rejected') expect((o.reason as { code?: string }).code).toBe('23503');
        const referenced = (await referencedBy(contractId)) === file.id;
        // 有引用就必須還有這一列；沒有引用才可以被刪掉
        if (referenced) expect(await diagramExists(file.id)).toBe(true);
        if (!(await diagramExists(file.id))) expect(referenced).toBe(false);
      }
    });

    it('刪草稿與換圖同時進行：不留下沒有任何契約引用的圖', async () => {
      for (let i = 0; i < ROUNDS; i += 1) {
        const original = newFile();
        const replacement = newFile();
        await insertDiagram(original);
        const contractId = await newContract(original.id);
        // 刪草稿：和 DELETE /api/contracts/[id] 同一個函式（先鎖住契約再讀編號、刪契約、沒有別的契約引用才刪圖）
        const removeDraft = run((tx) => deleteDraftReleasingDiagram(tx, contractId));
        // 換圖：和 POST .../layout-diagram 同一個順序，鎖住契約，契約還在才附上新圖（附上時寫新圖的資料列）
        const [removed] = await Promise.all([removeDraft, replaceDraft(contractId, replacement)]);
        // 兩邊都先鎖契約，不論誰先，草稿都刪得掉。沒刪掉時下面的檢查等於沒測到
        expect(removed.result).toBe('deleted');
        const orphans = await run(async (tx) =>
          (
            await tx.query<{ id: string }>(
              `SELECT d.id FROM org.contract_layout_diagrams d WHERE d.id = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM org.contracts c WHERE c.fields ->> 'layoutDiagramId' = d.id)`,
              [[original.id, replacement.id]],
            )
          ).rows,
        );
        expect(orphans).toEqual([]);
      }
    });
  });

  /** 換圖：鎖住契約，契約還在才呼叫 attachLayoutDiagram。 */
  function replaceDraft(contractId: string, replacement: LayoutDiagramFile) {
    return run(async (tx) => {
      const locked = await getContract(tx, contractId, 'update');
      if (!locked) return;
      await attachLayoutDiagram(tx, locked, replacement);
    });
  }
}
