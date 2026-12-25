// 位置格局示意圖的讀寫（#1337，migration 0520）。伺服器端專用：碰檔案儲存與資料庫。
// 所有 tx 方法在 withTx 給的交易內執行，RLS 負責組織隔離。交易內不得有 I/O（ADR-0012 決議 10），所以寫檔、讀檔與刪檔由呼叫端在交易外做：
//   上傳或換圖：交易內檢查權限與狀態 → 交易外 renderLayoutDiagram 與 storeLayoutDiagram → 交易內 attachLayoutDiagram（寫資料列、改契約欄位、沒有別的契約引用時刪舊圖的列）
//     → 提交後 discardLayoutDiagramFile 舊檔；沒有提交就 discardLayoutDiagramFile 剛寫的檔。
//   移除、刪草稿：交易內 detachLayoutDiagram / deleteDraftReleasingDiagram → 提交後刪檔。
//   提交結果不明（交易丟出例外、連查詢都失敗）時留著檔案：留孤兒檔比刪掉契約正在引用的圖安全（POST 的 committedOutcome）。
//   印這一頁時，標題下一行寫門牌與租賃範圍；沒有門牌（登記標示選了「無門牌」）時改寫房屋稅籍編號，判斷和第二條相同（lease-notice/premises-clause.ts 的 doorplateOf）。
//   預覽、送簽、列印：交易內 layoutDiagramToPrint 查資料列 → 交易外 loadLayoutDiagramPrint 讀檔並核對 SHA-256，讀不到或不符就停止。
// 圖的編號只存在契約欄位 `layoutDiagramId`，只有這裡寫。一張圖可以被好幾份契約引用（複製為新草稿、續約沿用），所以刪圖前先看有沒有別的契約引用。
import { buildObjectKey, discardPhoto, readVerifiedPhoto, sha256Hex, type FileStore } from '../file-store';
import { deleteDraftContract, getContract, saveDraft, type DeleteDraftResult } from '../contracts/repository';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractType } from '../labels';
import type { ContractFields, LeasePremisesFields, SignatureField } from '../types';
import { layoutDiagramPageRequired, type LayoutDiagramPrint } from './layout-diagram-page';
import { layoutDiagramIdOf } from './terms';

export { layoutDiagramIdOf };

/** 物件鍵是 org/<org_id>/layout-diagram/<編號>.jpg。資料庫的 CHECK 認這個格式。 */
const AREA = 'layout-diagram';
export const LAYOUT_DIAGRAM_CONTENT_TYPE = 'image/jpeg';

export interface LayoutDiagramFile {
  id: string;
  objectKey: string;
  sha256: string;
  width: number;
  height: number;
}

/** 讀不到檔案，或檔案內容和紀錄的 SHA-256 不符。預覽、送簽與列印遇到時停止，不印出空白框。 */
export class LayoutDiagramUnreadableError extends Error {
  constructor(message = '位置格局示意圖讀不到或內容不符，請重新上傳') {
    super(message);
    this.name = 'LayoutDiagramUnreadableError';
  }
}

/** 寫檔（交易外）。編號與物件鍵由這裡產生，寫失敗時不留檔。 */
export async function storeLayoutDiagram(store: FileStore, orgId: string, image: { jpeg: Uint8Array; width: number; height: number }): Promise<LayoutDiagramFile> {
  const id = newUlid();
  const objectKey = buildObjectKey(orgId, AREA, `${id}.jpg`);
  try {
    await store.write(objectKey, image.jpeg, { contentType: LAYOUT_DIAGRAM_CONTENT_TYPE });
  } catch (error) {
    await discardPhoto(store, objectKey);
    throw error;
  }
  return { id, objectKey, sha256: sha256Hex(image.jpeg), width: image.width, height: image.height };
}

/** 刪檔（交易外）。失敗只記錄。 */
export async function discardLayoutDiagramFile(store: FileStore, objectKey: string | null | undefined): Promise<void> {
  await discardPhoto(store, objectKey);
}

const COLUMNS = 'id, object_key, sha256, width, height';
interface Row {
  id: string;
  object_key: string;
  sha256: string;
  width: number;
  height: number;
}
const toFile = (r: Row): LayoutDiagramFile => ({ id: r.id, objectKey: r.object_key, sha256: r.sha256, width: r.width, height: r.height });

/** 這個組織的一張圖。別的組織的與不存在的都回 null。 */
export async function findLayoutDiagram(tx: OrgTx, id: string): Promise<LayoutDiagramFile | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.contract_layout_diagrams WHERE id = $1`, [id]);
  return rows[0] ? toFile(rows[0]) : null;
}

/** 還有沒有契約（任何狀態）引用這張圖。 */
export async function isLayoutDiagramReferenced(tx: OrgTx, id: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM org.contracts WHERE fields ->> 'layoutDiagramId' = $1 LIMIT 1`, [id]);
  return rows.length > 0;
}

/**
 * 沒有契約引用時刪掉這張圖的資料列，回檔案位置讓呼叫端在提交之後刪檔；還有引用、或圖不存在時回 null。
 * 先查再刪：資料庫的觸發器是最後一道（還有引用時擋下刪除），這裡不讓正常流程撞到它。
 */
export async function releaseLayoutDiagram(tx: OrgTx, id: string): Promise<string | null> {
  if (await isLayoutDiagramReferenced(tx, id)) return null;
  const { rows } = await tx.query<{ object_key: string }>('DELETE FROM org.contract_layout_diagrams WHERE id = $1 RETURNING object_key', [id]);
  return rows[0]?.object_key ?? null;
}

/**
 * 刪草稿：鎖住契約、讀圖的編號、刪契約、沒有別的契約引用才刪圖的資料列（#1337）。DELETE /api/contracts/[id] 與並行測試（src/lib/pg/layout-diagram-suite.ts）共用這一個函式。
 * 先鎖住契約再讀編號：和換圖（同樣先鎖住契約）同時進行時，讀到的是換圖之後的編號，不會漏刪新圖。拿掉這個鎖，並行測試會失敗。
 * 回刪除的結果，與要在提交之後刪的檔案位置（只有 `deleted` 且圖沒有別的契約引用時才有）。
 */
export async function deleteDraftReleasingDiagram(tx: OrgTx, id: string): Promise<{ result: DeleteDraftResult; releasedObjectKey: string | null }> {
  const locked = await getContract(tx, id, 'update');
  const diagramId = locked ? layoutDiagramIdOf(locked.fields) : undefined;
  const result = await deleteDraftContract(tx, id);
  if (result !== 'deleted' || !diagramId) return { result, releasedObjectKey: null };
  return { result, releasedObjectKey: await releaseLayoutDiagram(tx, diagramId) };
}

/** 附上圖或移除圖時要的草稿內容：鎖住這一列之後讀到的值。簽名框原樣寫回。 */
export interface LockedDraft {
  id: string;
  fields: ContractFields;
  signature_fields: SignatureField[];
}

/**
 * 把新圖掛到草稿：寫圖的資料列、改契約欄位的編號、舊圖沒有別的契約引用時刪掉它的資料列。
 * 回舊圖的檔案位置（要刪的），給呼叫端在提交之後刪檔。契約必須已在同一個交易鎖住（getContract(tx, id, 'update')）而且是草稿，由呼叫端檢查。
 */
export async function attachLayoutDiagram(
  tx: OrgTx,
  contract: LockedDraft,
  file: LayoutDiagramFile,
): Promise<{ saved: boolean; replacedObjectKey: string | null }> {
  await tx.query(
    `INSERT INTO org.contract_layout_diagrams (id, org_id, object_key, sha256, width, height)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5)`,
    [file.id, file.objectKey, file.sha256, file.width, file.height],
  );
  const previous = layoutDiagramIdOf(contract.fields);
  const saved = await saveDraft(tx, contract.id, { fields: { ...contract.fields, layoutDiagramId: file.id } as unknown as ContractFields, signature_fields: contract.signature_fields });
  if (!saved) return { saved: false, replacedObjectKey: null };
  return { saved: true, replacedObjectKey: previous ? await releaseLayoutDiagram(tx, previous) : null };
}

/** 從草稿移除圖：拿掉契約欄位的編號、沒有別的契約引用時刪掉資料列。回要刪的檔案位置；草稿沒有圖時 saved 是 true、位置是 null。 */
export async function detachLayoutDiagram(
  tx: OrgTx,
  contract: LockedDraft,
): Promise<{ saved: boolean; removedObjectKey: string | null }> {
  const previous = layoutDiagramIdOf(contract.fields);
  const rest = { ...contract.fields } as Record<string, unknown>;
  delete rest.layoutDiagramId;
  const saved = await saveDraft(tx, contract.id, { fields: rest as unknown as ContractFields, signature_fields: contract.signature_fields });
  if (!saved) return { saved: false, removedObjectKey: null };
  return { saved: true, removedObjectKey: previous ? await releaseLayoutDiagram(tx, previous) : null };
}

/**
 * 預覽、送簽與列印前，交易內查出要印的圖的資料列。回傳值：
 * - undefined：這份契約不印位置格局示意圖（更早的範本版本、選全部、沒有圖、不收圖的合約類型）。
 * - null：要印，但找不到圖的資料列（不該發生：資料庫擋住引用不存在的圖）。呼叫端照讀不到處理。
 * - 資料列：要印的圖。
 */
export async function layoutDiagramToPrint(tx: OrgTx, type: ContractType, fields: ContractFields): Promise<LayoutDiagramFile | null | undefined> {
  if (!layoutDiagramPageRequired(type, fields)) return undefined;
  return findLayoutDiagram(tx, (fields as LeasePremisesFields).layoutDiagramId as string);
}

/** 交易外讀圖並核對 SHA-256。`file` 是 layoutDiagramToPrint 的結果。讀不到、讀取失敗或內容不符時丟 LayoutDiagramUnreadableError。 */
export async function loadLayoutDiagramPrint(store: FileStore, file: LayoutDiagramFile | null | undefined): Promise<LayoutDiagramPrint | undefined> {
  if (file === undefined) return undefined;
  if (file === null) throw new LayoutDiagramUnreadableError();
  const bytes = await readLayoutDiagramBytes(store, file);
  return { jpeg: bytes };
}

/** 讀一張圖的內容並核對 SHA-256。讀不到、讀取失敗或內容不符時丟 LayoutDiagramUnreadableError。 */
export async function readLayoutDiagramBytes(store: FileStore, file: LayoutDiagramFile): Promise<Uint8Array> {
  let bytes: Uint8Array | null;
  try {
    bytes = await readVerifiedPhoto(store, { objectKey: file.objectKey, sha256: file.sha256 });
  } catch (error) {
    console.error('[layout-diagram] 讀取位置格局示意圖失敗', error);
    throw new LayoutDiagramUnreadableError();
  }
  if (!bytes) throw new LayoutDiagramUnreadableError();
  return bytes;
}
