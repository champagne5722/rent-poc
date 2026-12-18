import { createTitleholder, listOrgTitleholders, type Titleholder } from '../../../titleholders';
import { recordDeclaration } from '../../../third-party-declarations/test-kit';
import {
  addCategory,
  addCustomItem,
  disableCategory,
  disableItem,
  listCategories,
  listVocabulary,
} from '../../../properties';
import {
  registerMovable,
  replaceMovable,
  replaceMovableHoldings,
  retireMovable,
  type HoldingInput,
  type MovableFailure,
} from '../../../movables';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import type { OrgCode, PartyCode } from '../codes';
import type { MovableRec } from '../movables';
import { setSeedClock } from '../../../pg/seed-clock';
import { blocked, orgContextOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';
import { withAddresses } from '../asset-list-rows';

// 動產：類別與種類、登記、拆分與汰換、退場、持有關係（build-order：movable_catalog、movables）。
// 管理方（D、B、E）的動產要放進受託的租賃單位，位置的閘要求有效的委託，所以排在委託案件之後（seedHostMovables）。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

async function inOrg<T>(ctx: SeedCtx, org: OrgCode, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  // 管理方的動產在案件進行時登記：把資料庫的「現在」撥到那一刻，位置的閘才看得到當時有效的申請
  return withTx(orgContextOf(ctx, org), async (tx) => {
    if (ctx.clockAt) await setSeedClock(tx, ctx.clockAt);
    return fn(tx);
  });
}

export async function seedMovableCatalog(ctx: SeedCtx): Promise<void> {
  const customCategories = ctx.data.movableCategories.filter((c) => c.scope !== 'platform');
  for (const category of customCategories) {
    const org = category.scope as OrgCode;
    const created = await inOrg(ctx, org, async (tx) => {
      const existing = (await listCategories(tx, { includeDisabled: true })).find((c) => c.name === category.name);
      if (existing) return false;
      const result = await addCategory(tx, { name: category.name, nature: category.physical ? 'physical' : 'service' });
      if (!result.ok) throw new Error(`新增類別 ${category.name} 失敗：${result.reason}`);
      return true;
    });
    record(ctx, `動產類別：${org} ${category.name}`, created);
  }
  for (const kind of ctx.data.movableKinds.filter((k) => k.scope !== 'platform')) {
    const org = kind.scope as OrgCode;
    const created = await inOrg(ctx, org, async (tx) => {
      const existing = (await listVocabulary(tx, { includeDisabled: true })).find((i) => i.name === kind.name);
      if (existing) return false;
      const category = (await listCategories(tx, { includeDisabled: true })).find((c) => c.name === kind.category);
      if (!category) throw new Error(`找不到類別 ${kind.category}`);
      const result = await addCustomItem(tx, kind.name, category.id);
      if (!result.ok) throw new Error(`新增種類 ${kind.name} 失敗：${result.reason}`);
      return true;
    });
    record(ctx, `動產種類：${org} ${kind.name}`, created);
  }
}

/** 停用的類別與種類：要等動產登記完才能停用（停用的種類不能再登記新動產）。 */
export async function disableCatalogEntries(ctx: SeedCtx): Promise<void> {
  for (const category of ctx.data.movableCategories.filter((c) => c.scope !== 'platform' && !c.enabled)) {
    const org = category.scope as OrgCode;
    const done = await inOrg(ctx, org, async (tx) => {
      const found = (await listCategories(tx, { includeDisabled: true })).find((c) => c.name === category.name);
      if (!found) throw new Error(`找不到類別 ${category.name}`);
      return (await disableCategory(tx, found.id)) === 'disabled';
    });
    record(ctx, `停用動產類別：${org} ${category.name}`, done);
  }
  for (const kind of ctx.data.movableKinds.filter((k) => k.scope !== 'platform' && !k.enabled)) {
    const org = kind.scope as OrgCode;
    const done = await inOrg(ctx, org, async (tx) => {
      const found = (await listVocabulary(tx, { includeDisabled: true })).find((i) => i.name === kind.name);
      if (!found) throw new Error(`找不到種類 ${kind.name}`);
      return (await disableItem(tx, found.id)) === 'disabled';
    });
    record(ctx, `停用動產種類：${org} ${kind.name}`, done);
  }
}

/** 組織認領的所有權人，依名稱。不存在時依資料建立（組織來源，記為自己的或外人），並記第三人資料的聲明。 */
async function ensureTitleholder(
  ctx: SeedCtx,
  org: OrgCode,
  spec: { name: string; kind: 'natural_person' | 'legal_entity'; taxId?: string | null; relation: 'own' | 'external' },
): Promise<Titleholder> {
  return inOrg(ctx, org, async (tx) => {
    const found = (await listOrgTitleholders(tx)).find((t) => t.name === spec.name);
    if (found) return found;
    const created = await createTitleholder(tx, { kind: spec.kind, name: spec.name, taxId: spec.taxId ?? null, representativeMasked: null, relation: spec.relation }, { now: ctx.now });
    if (!created.ok) throw new Error(`建立所有權人 ${spec.name} 失敗：${created.reason}`);
    const declared = await recordDeclaration(tx, { subjectKind: 'titleholder', subjectId: created.titleholder.titleholder_id, basis: 'consent_obtained' });
    if (declared.outcome !== 'recorded') throw new Error(`記錄 ${spec.name} 的第三人資料聲明失敗：${declared.outcome}`);
    return created.titleholder;
  });
}

/** 還不在謄本上的家族成員、法人自己與外部所有權人：組織來源的所有權人，先備好，登記動產時預設持有才完整。 */
export async function seedOrgTitleholders(ctx: SeedCtx): Promise<void> {
  const natural = (code: PartyCode) => ctx.data.parties.find((p) => p.code === code)!;
  const todo: Array<{ org: OrgCode; party: PartyCode; relation: 'own' | 'external' }> = [
    { org: 'OW-CHEN', party: 'PT-CHEN-HUA', relation: 'own' },
    { org: 'OW-CHEN', party: 'PT-CHEN-MEI', relation: 'own' },
    { org: 'OW-CHEN', party: 'PT-CHEN-AN', relation: 'own' },
    { org: 'OW-LIN', party: 'PT-APPLIANCE-CO', relation: 'external' },
  ];
  for (const t of todo) {
    const party = natural(t.party);
    const before = await inOrg(ctx, t.org, async (tx) => (await listOrgTitleholders(tx)).some((x) => x.name === party.name));
    const found = await ensureTitleholder(ctx, t.org, { name: party.name, kind: party.kind === 'legal' ? 'legal_entity' : 'natural_person', taxId: 'taxId' in party ? party.taxId : null, relation: t.relation });
    ctx.titleholders.set(`${t.org}:${t.party}`, found.titleholder_id);
    record(ctx, `所有權人：${t.org} ${party.name}`, !before);
  }
  // 管理方自己持有動產：以組織本身為所有權人（法人，統編同組織）
  for (const orgRec of ctx.data.organizations.filter((o) => o.side === 'operator' && (o.code === 'D' || o.code === 'B'))) {
    const before = await inOrg(ctx, orgRec.code, async (tx) => (await listOrgTitleholders(tx)).some((x) => x.name === orgRec.name));
    await ensureTitleholder(ctx, orgRec.code, { name: orgRec.name, kind: 'legal_entity', taxId: orgRec.taxId ?? null, relation: 'own' });
    record(ctx, `所有權人：${orgRec.code} ${orgRec.name}`, !before);
  }
}

function partyTitleholderId(ctx: SeedCtx, org: OrgCode, holders: readonly Titleholder[], party: PartyCode): string {
  const name = ctx.data.parties.find((p) => p.code === party)!.name;
  const found = holders.find((h) => h.name === name);
  if (!found) throw new Error(`${org} 沒有所有權人 ${name}`);
  return found.titleholder_id;
}

async function holdingsFor(ctx: SeedCtx, rec: MovableRec, holders: readonly Titleholder[]): Promise<HoldingInput[] | null> {
  const h = rec.holding;
  if (h.form === 'unknown') return [];
  if (h.form === 'external') {
    const found = holders.find((t) => t.name === h.ownerName);
    if (!found) throw new Error(`找不到外部所有權人 ${h.ownerName}`);
    return [{ titleholderId: found.titleholder_id, mode: 'sole', share: { num: 1, den: 1 } }];
  }
  if (h.form === 'sole') {
    const name = ctx.data.parties.find((p) => p.code === h.holder)?.name ?? ctx.data.organizations.find((o) => o.code === h.holder)?.name;
    const found = holders.find((t) => t.name === name);
    if (!found) throw new Error(`找不到所有權人 ${name}`);
    return [{ titleholderId: found.titleholder_id, mode: 'sole', share: { num: 1, den: 1 } }];
  }
  return h.holders.map((x) => ({
    titleholderId: partyTitleholderId(ctx, rec.org, holders, x.party),
    mode: 'common' as const,
    share: { num: x.share[0], den: x.share[1] },
    ...(h.presumed ? { presumed: true } : {}),
  }));
}

const sameHolding = (a: readonly HoldingInput[], b: ReadonlyArray<{ titleholderId: string; mode: string; share: { num: number; den: number } | null }>) =>
  a.length === b.length && a.every((x) => b.some((y) => y.titleholderId === x.titleholderId && y.mode === x.mode && y.share?.num === x.share?.num && y.share?.den === x.share?.den));

async function registerOne(ctx: SeedCtx, rec: MovableRec): Promise<void> {
  const kindId = await inOrg(ctx, rec.org, async (tx) => {
    const found = (await listVocabulary(tx, { includeDisabled: true })).find((i) => i.name === rec.kind);
    if (found) return found.id;
    // 規格把「沙發」「除濕機」列為平台預設種類，但實際的預設只有 10 個（types.ts 的 EQUIPMENT_OPTIONS，第一版不新增預設種類），
    // 所以用到它的組織自己新增成自訂種類
    const category = (await listCategories(tx, { includeDisabled: true })).find((c) => c.name === rec.category);
    if (!category) throw new Error(`找不到類別 ${rec.category}`);
    const added = await addCustomItem(tx, rec.kind, category.id);
    if (!added.ok) throw new Error(`新增種類 ${rec.kind} 失敗：${added.reason}`);
    return added.item.id;
  });
  const unitId = rec.unit ? unitHandle(ctx, rec.unit).unitId : null;
  const fields = {
    name: rec.name,
    rentalUnitId: unitId,
    // 位置說明裡的物件代號換成地址：這段文字直接顯示在畫面上
    ...(rec.locationNote ? { locationNote: withAddresses(rec.locationNote) } : {}),
  };
  const clock = { now: ctx.clockAt ?? ctx.now };
  const unfail = (result: { ok: false; reason: MovableFailure | string }) => new Error(`${rec.code} 登記失敗：${result.reason}`);
  const retiredOn = rec.retired ? noon(rec.retired.on) : null;

  // 拆分與汰換：MV-01 一次登記 3 台，拆出 1 台汰換成 MV-03，拆出的那一筆就是 MV-02
  if (rec.code === 'MV-02' || rec.code === 'MV-03') return;
  if (rec.code === 'MV-01') {
    const replacement = ctx.data.movables.find((m) => m.code === 'MV-03')!;
    const retired = ctx.data.movables.find((m) => m.code === 'MV-02')!;
    const result = await inOrg(ctx, rec.org, async (tx) => {
      const reg = await registerMovable(tx, { kindId, ...fields, quantity: rec.originalQuantity ?? rec.quantity ?? 1 }, clock);
      if (!reg.ok) throw unfail(reg);
      const done = await replaceMovable(
        tx,
        reg.movable.id,
        { quantity: 1, replacement: { kind: 'register', name: replacement.name, rentalUnitId: unitId } },
        { now: noon(retired.retired!.on) },
      );
      if (!done.ok) throw new Error(`MV-01 汰換失敗：${done.reason}`);
      return { first: reg.movable.id, retired: done.retired.id, replacement: done.replacement.id };
    });
    ctx.movables.set('MV-01', result.first);
    ctx.movables.set('MV-02', result.retired);
    ctx.movables.set('MV-03', result.replacement);
    return;
  }

  const id = await inOrg(ctx, rec.org, async (tx) => {
    const reg = await registerMovable(tx, { kindId, ...fields, quantity: rec.quantity ?? 1 }, clock);
    if (!reg.ok) throw unfail(reg);
    return reg.movable.id;
  });
  ctx.movables.set(rec.code, id);
  if (rec.status === 'retired' && retiredOn && rec.retired) {
    const reason = rec.retired.reason === 'given_away' ? 'removed_out' : rec.retired.reason === 'scrapped' ? 'scrapped' : 'entry_error';
    await inOrg(ctx, rec.org, async (tx) => {
      const done = await retireMovable(tx, id, { reason, confirmed: true }, { now: retiredOn });
      if (!done.ok) throw new Error(`${rec.code} 退場失敗：${done.reason}`);
    });
  }
}

async function movableExists(ctx: SeedCtx, rec: MovableRec): Promise<string | null> {
  // 以組織加名稱加單位加使用狀態找：同一組織、同名同單位同狀態的動產，示範資料裡以編號順序對應
  const rows = await inOrg(ctx, rec.org, async (tx) =>
    (
      await tx.query<{ id: string }>(
        `SELECT m.id FROM org.movables m
           JOIN org.equipment_vocabulary v ON v.id = m.kind_id
          WHERE v.name = $1 AND coalesce(m.name, '') = $2 AND coalesce(m.rental_unit_id, '') = coalesce($3, '') AND coalesce(m.location_note, '') = $4
          ORDER BY m.id`,
        [rec.kind, rec.name, rec.unit ? unitHandle(ctx, rec.unit).unitId : null, rec.locationNote ? withAddresses(rec.locationNote) : ''],
      )
    ).rows,
  );
  return rows.length > 0 ? rows[0].id : null;
}

async function seedMovableGroup(ctx: SeedCtx, recs: readonly MovableRec[]): Promise<void> {
  for (const rec of recs) {
    // 同組織同種類同名同位置的動產，以編號順序對應：重跑時用「已建出幾筆」判斷
    const sameGroup = recs.filter((r) => r.org === rec.org && r.kind === rec.kind && r.name === rec.name && r.unit === rec.unit && (r.locationNote ?? '') === (rec.locationNote ?? ''));
    const existingCount = await inOrg(ctx, rec.org, async (tx) =>
      (
        await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM org.movables m
             JOIN org.equipment_vocabulary v ON v.id = m.kind_id
            WHERE v.name = $1 AND coalesce(m.name, '') = $2 AND coalesce(m.rental_unit_id, '') = coalesce($3, '') AND coalesce(m.location_note, '') = $4`,
          [rec.kind, rec.name, rec.unit ? unitHandle(ctx, rec.unit).unitId : null, rec.locationNote ? withAddresses(rec.locationNote) : ''],
        )
      ).rows[0].n,
    );
    const order = sameGroup.findIndex((r) => r.code === rec.code);
    // MV-01、MV-02、MV-03 一起建，其中 MV-01 的名稱與 MV-02 相同：整組算一次
    const alreadyBuilt = existingCount > order;
    if (!alreadyBuilt) {
      try {
        await registerOne(ctx, rec);
      } catch (error) {
        // 管理方的動產要放進受託的租賃單位。申請接受超過 30 天又沒有送簽的合約時，資料庫判定申請失效，位置的閘關上，
        // 要等案件簽署完成（申請才持續有效）。簽署流程在 route 內無法注入時間，這一筆先記為做不到
        if (error instanceof Error && error.message.includes('unit_not_found') && !OWNER_SIDE(ctx).has(rec.org)) {
          blocked(ctx, `動產：${rec.code}`, '受託的租賃單位沒有有效的申請（申請接受超過 30 天且合約沒有送簽），位置的閘擋下。');
          continue;
        }
        throw error;
      }
    } else if (!ctx.movables.has(rec.code)) {
      const id = await movableExists(ctx, rec);
      if (id) ctx.movables.set(rec.code, id);
    }
    record(ctx, `動產：${rec.code}`, !alreadyBuilt);
  }
}

async function applyHoldings(ctx: SeedCtx, recs: readonly MovableRec[]): Promise<void> {
  for (const rec of recs) {
    const id = ctx.movables.get(rec.code);
    if (!id) continue;
    const changed = await inOrg(ctx, rec.org, async (tx) => {
      const holders = await listOrgTitleholders(tx);
      const want = await holdingsFor(ctx, rec, holders);
      if (!want) return false;
      const { rows } = await tx.query<{ titleholder_id: string; mode: string; share_num: number | null; share_den: number | null }>(
        `SELECT h.titleholder_id, h.mode, h.share_num, h.share_den FROM org.movable_holdings h
          WHERE h.movable_id = $1 AND NOT EXISTS (SELECT 1 FROM org.movable_holding_endings e WHERE e.org_id = h.org_id AND e.holding_id = h.id)`,
        [id],
      );
      const have = rows.map((r) => ({ titleholderId: r.titleholder_id, mode: r.mode, share: r.share_num === null || r.share_den === null ? null : { num: r.share_num, den: r.share_den } }));
      if (sameHolding(want, have)) return false;
      // 不再使用的動產不能改持有關係；預設帶入的結果與規格不同時，只能保留預設
      const status = (await tx.query<{ status: string }>('SELECT status FROM org.movables WHERE id = $1', [id])).rows[0].status;
      if (status !== 'in_use') return false;
      const done = await replaceMovableHoldings(tx, id, want, { now: ctx.now });
      if (!done.ok) throw new Error(`${rec.code} 持有關係寫入失敗：${done.reason}`);
      return true;
    });
    record(ctx, `動產持有關係：${rec.code}`, changed);
  }
}

const OWNER_SIDE = (ctx: SeedCtx) => new Set<OrgCode>(ctx.data.organizations.filter((o) => o.side === 'owner').map((o) => o.code));

export async function seedOwnerMovables(ctx: SeedCtx): Promise<void> {
  const owners = OWNER_SIDE(ctx);
  const recs = ctx.data.movables.filter((m) => owners.has(m.org));
  await seedOrgTitleholders(ctx);
  await seedMovableGroup(ctx, recs);
  await applyHoldings(ctx, recs);
}

/** 管理方（D、B、E）的動產：放進受託的租賃單位，委託案件之後才能放。 */
export async function seedHostMovables(ctx: SeedCtx, at: Date | null = null): Promise<void> {
  ctx.clockAt = at;
  const owners = OWNER_SIDE(ctx);
  const recs = ctx.data.movables.filter((m) => !owners.has(m.org));
  try {
    await seedMovableGroup(ctx, recs);
    await applyHoldings(ctx, recs);
  } catch (error) {
    // 管理方的動產放進受託的租賃單位：位置的閘要求申請現在有效，而同一批單位後來的申請會讓前一份申請的物件列封存。做不到的記下原因，不中斷
    blocked(ctx, '動產：管理方（D、B）的動產', `位置的閘擋下：${error instanceof Error ? error.message : String(error)}`);
  }
  await disableCatalogEntries(ctx);
}
