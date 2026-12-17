// 已成立物件的修正建號：申請人補傳新謄本與讀結果，平台營運者核准或駁回（MIL-219，migration 0030_properties）。
// 沒有新表：檔案資訊與決定都存在 registry.review_items 的 payload（definer-only 表，已登記）。
// 這個模組只登記五個 registry 函式的跨組織探測與個資揭露規則。內部函式 registry.anchor_rekey_blocker 沒有給 app_rw EXECUTE，不登記。
import { newUlid } from '../ulid';
import type { RegistryFunctionCase, RlsRegistration } from './types';

const OPERATOR_IN_ORG =
  '營運者專用，在申請組織的 operator 脈絡內呼叫：先確認 app.operator_id 是平台組織的成員，而且 app.org_id 不是平台組織，組織成員與其他脈絡呼叫會被拒（MIL-219）';

const registryFunctions: Record<string, RegistryFunctionCase> = {
  'registry.attach_rekey_transcript': {
    probe: (tx, { anchorId }) =>
      tx.query(
        `SELECT * FROM registry.attach_rekey_transcript($1, $2, 'org/' || current_setting('app.org_id', true) || '/rekey-transcripts/probe.pdf', repeat('a', 64), 1, 'application/pdf', 'probe.pdf')`,
        [anchorId, newUlid()],
      ),
    reason:
      '以物件 ID 補傳修正建號的新謄本。必須是組織成員（有 app.party_id）。呼叫者組織沒有營運資料指向該物件就失敗，與物件不存在的錯誤相同（P0002）',
    disclosure: {
      kind: 'none',
      reason:
        '寫入函式，只改呼叫者自己組織開著的修正建號項目。回結果代碼（attached、no_open_request、not_verified）與自己補傳的謄本 ID。不讀別的組織的任何東西，新建號有沒有人持有、有沒有別的組織申請修正，回應看不出來。不含執業人員資料',
    },
  },
  'registry.anchor_rekey_state': {
    probe: (tx, { anchorId }) => tx.query('SELECT * FROM registry.anchor_rekey_state($1)', [anchorId]),
    reason:
      '以物件 ID 讀自己組織最新一筆修正建號。必須是組織成員（有 app.party_id）。呼叫者組織沒有營運資料指向該物件就失敗，與物件不存在的錯誤相同（P0002）。項目只認 payload 的申請組織，別的組織的修正建號讀不到',
    disclosure: {
      kind: 'none',
      reason:
        '回自己組織最新一筆修正建號的狀態（none、pending、approved、rejected）、申請的新建號、新謄本有沒有補傳與檔名、駁回時營運者寫的原因與結案時間。原因是營運者寫的文字：函式擋下證號與過長的文字，營運者不得寫別人的資料（審核台的說明與預設文字提醒）。不回項目 ID、組織、節點、檔案的 key 與 SHA-256，也不回新建號有沒有被別人持有。不含執業人員資料',
    },
  },
  'registry.anchor_rekey_detail': {
    probe: null,
    reason: OPERATOR_IN_ORG,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用。回項目的狀態、物件現在的建號、申請的新建號、申請組織已核對的遮罩登記名義人、新謄本的檔名、駁回原因，與核准現在會不會被擋下的原因碼（blocker）。key_in_use 只表示「別的已成立物件或別的已驗證節點持有新建號」，不指出是哪個組織、物件或節點。不回檔案的 key 與 SHA-256、別的組織的 ID',
    },
  },
  'registry.read_rekey_transcript': {
    probe: null,
    reason: OPERATOR_IN_ORG,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用。回新謄本原檔的 key、SHA-256、檔案類型與檔名，是營運者開啟檔案的唯一入口。同交易在申請組織的鏈寫 vault.read（行為者是營運者），先有紀錄才拿得到 key。項目不存在、不是這個組織的、還沒補傳謄本回 0 列，不寫事件。不含執業人員資料',
    },
  },
  'registry.decide_anchor_rekey': {
    probe: null,
    reason: OPERATOR_IN_ORG,
    disclosure: {
      kind: 'none',
      reason:
        '營運者專用的寫入函式。判定人取自交易脈絡，沒有參數可以傳入。回結果代碼（approved、unchanged、rejected、blocked、checks_failed、not_found、already_resolved）、blocked 時的原因碼，與申請組織自己的物件 ID（通知連結用）。核准時讀別的組織的鍵（verified_ownership_keys 與已成立的錨點）判斷新建號有沒有人持有，結果只回給營運者，不寫進任何組織的資料；申請人只看到已核准或已駁回加營運者寫的原因。寫入限申請組織的鏈（anchor.rekey.approve 與 anchor.rekey.reject，行為者是營運者）。不通知任何其他組織',
    },
  },
};

export const anchorRekeyRls: RlsRegistration = {
  registryFunctions,
};
