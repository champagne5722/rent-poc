# 點點簽（DottedSign）整合筆記

給接手開發團隊的整合備忘。

程式碼入口是點點簽 adapter：`src/lib/signing-module/dottedsign-adapter.ts`。點點簽 API 的細節全部集中在這裡，包含請求組裝、座標轉換、簽章驗證、webhook 解析與文件下載。HTTP client 與 token 在 `src/lib/dottedsign.ts`，由簽署模組組裝時注入 adapter。

route handler 與合約層只呼叫簽署模組（`src/lib/signing-module/index.ts`），看不到服務商任務編號（ADR-0010）。簽署模組依環境變數選用點點簽 adapter 或 Mock adapter。

文件來源：<https://developer.dottedsign.com/v1.0-sandbox/>（AI 可讀清單：`/v1.0-sandbox/llms.txt`）。

## 認證

- **OAuth2 Client Credentials flow**（伺服器對伺服器）。
- Token endpoint：`POST https://api.sandbox.dottedsign.com/v1/oauth/token`，**JSON body**（非 form-encoded）：`{ grant_type: "client_credentials", client_id, client_secret, scope }`。
- scope 以空格分隔。本專案用到：
  - `sign_tasks.general.write`（建立簽署任務）
  - `sign_tasks.general.read`（查詢）
  - `sign_tasks.management.write`（撤回 void）
  - `sign_tasks.download.read`（下載已簽文件）
- 回應含 `access_token` / `expires_in`（實測範例為 172800 秒＝48 小時）。`src/lib/dottedsign.ts` 有做過期前 60 秒的快取換發。
- **token 交換必須在伺服器端**——client secret 不能進前端，這也是本專案必須有後端的原因之一（另一個是 webhook）。

## 建立簽署任務

`POST /v1/sign_tasks`，重點欄位：

- `base64_file`：合約 PDF 的 base64 字串（我們自產 PDF，不用點點簽範本）。
- `file_name`：**不得含 `. " * : < > ? / \ | ~ # % & { }` 開頭或特殊字元**（regex 限制見 API spec），程式已做清洗。
- ⚠️ **必帶 `start: true`**：預設 `false` 只建立點點簽端的「草稿」，不會寄信給任何簽署人，且草稿不能 void（只能 delete）。實測踩過。
- `has_order: true`：依序簽署。**stages 陣列順序＝簽署順序**，順序由呼叫端決定。租賃合約目前是 `[乙方, 甲方]`。
- 每個 stage：`{ name, email, stage_type: "sign", field_settings }`。
- 建立後任務是非同步轉成 `waiting`。回應後立刻取簽署連結會回 `400035 task_not_waiting`。
- ⚠️ `stage_setting.decline_enable` 不要硬帶 `true`：signer 若同時是 task owner（帳號本人信箱）會回 `400417 invalid stage_setting`，官方規定 owner 必須為 `false`。省略讓 API 用預設值（owner 預設 false、其他人預設 true）。已實測踩過。
- `field_settings` 每項：`{ field_type: "signature", page, coord, options: { force: true } }`。
- 回應：`{ data: { task_id: <integer> } }`。

## 座標系（重要眉角）

- 點點簽 `coord` 格式：`[left-x, bottom-y, right-x, top-y]`，**原點在左下**（PDF 慣例）。
- 本系統內部（`SignatureField`）存**相對比例**（0~1，原點左上、y 向下，同瀏覽器慣例），送簽時在 `toDsCoord()` 轉換。
- ✅ **coord 單位已實測確認為 PDF points**（A4 = 595.28 × 841.89 pt）：2026-08-01 以任務 466 實測，簽名精確落在指定座標，`toDsCoord()` 轉換正確。
- 前端拖拉像素 → 比例的轉換（除以渲染尺寸）原本在 `SignatureFieldEditor.tsx`，已隨舊建約精靈在 #903 移除；新版簽署區編輯由 issue #949 到 #951 補上時沿用同一個換算。

## 撤回與下載

- 撤回：`POST /v1/sign_tasks/void`，body `{ task_id: <integer> }`（注意是 body 不是 path 參數）。
  - ⚠️ **草稿狀態（`start: false` 建立的）不能 void**，會回 `403036 task_not_accessible`，只能 delete。可先以 `GET /v1/sign_tasks?task_id=...`（query 參數，不是 path）查 `access_info.void` 確認權限。
- 已簽文件下載：`GET /v1/sign_tasks/download_link?task_id=...&file_types[]=task`。回傳的是**下載連結**而非檔案本體。
  - ✅ 回應形狀已實測：`{ data: { task: "<S3 預簽連結>" } }`，key 對應 `file_types[]` 的值。連結會 302 轉址，client 要跟隨。
  - Sandbox 下載的 PDF 蓋有「Sample by DottedSign」浮水印，正式環境無。
- Audit Trail File：同一個端點加 `file_types[]=audit_trail`（可與 `task` 同一次要求，回應 `data` 會有兩個 key），scope 一樣是 `sign_tasks.download.read`。官方註明 `audit_trail` 需任務為 completed／declined／voided；預簽連結 **15 分鐘失效**。

## 完成時保存文件

- 文件保存歸簽署模組（MIL-58、ADR-0010 決議 10），以簽署任務為鍵。全員完成的交易提交後，模組逐種呼叫 adapter 的 `downloadFile`。
- 點點簽 adapter 每種文件各打一次 `download_link`，再下載預簽連結。檔案寫進 `data/sign-task-files/<簽署任務 id>/`，`sign_task_files` 表記檔名、路徑、大小與狀態。
- MIL-58 前的紀錄原本存在以合約為鍵的 `contract_files` 表。`ensureSchema()` 開檔時把它回填進 `sign_task_files`，再刪除這張表（MIL-60）。路徑仍指向 `data/contract-files/<合約 id>/`，舊檔案不搬也不刪。
- **刻意放在狀態轉移的交易之外**：抓檔是外部 IO，失敗不回滾合約狀態，只把錯誤寫進 `sign_task_files.status = 'failed'` 與 `error`。模組吞掉所有例外，避免 webhook 回非 2xx。點點簽會重試，單日 10 次投遞失敗會停掉整個 application 的 webhook。
- 補抓：`POST /api/contracts/[id]/files`（強制重抓，全成功回 200、有失敗回 207）。下載端點在檔案不存在時也會當場補抓一次。
- 下載端點：`GET /api/contracts/[id]/signed-pdf`、`GET /api/contracts/[id]/audit-trail`，未完成狀態回 409 與明確訊息；`GET /api/contracts/[id]/files` 列出保存狀態。
- mock adapter 保存送簽時收到的 PDF（`data/mock-signing/<任務編號>.pdf`），充當已簽 PDF 示意。沒有 Audit Trail File，下載回 409 說明。MIL-58 前送簽、之後才完成的 mock 合約沒有這份 PDF，保存會失敗。

## 簽署連結（share_link API）

- 官方機制：`GET /v1/sign_tasks/share_link?task_ids=...&email=<簽署人>`（scope `sign_tasks.general.write`），回 `{ data: { share_link } }`，可加 `redirect_url`（簽完導回）與 `short=true`。搭配建立任務時 `stage_setting.informable: false`（不寄邀請信）就是官方的「系統自行派發簽署連結」模式，也允許 iframe 內嵌。
- ⚠️ 參數名實測是 `task_ids`（reference 寫 `task_ids[]` 會被打回 `400998`）。
- ✅ **403002 已解除**（2026-08-02 實測）：client credentials token 對 task 470 呼叫成功回 `data.share_link`（`https://sandbox.dottedsign.com/task?code=<JWT>`）。2026-08-01 曾一律回 `403002 not allow for this action`（當時已排除 owner、`informable`、scope 等假設，研判是 Application 層級閘門），未改任何設定即恢復，原因不明；若復發，優先向點點簽支援查 Application 動作閘門。系統的「取得簽署連結」按鈕（`GET /api/contracts/[id]/sign-link`）已走此端點。
- ✅ **重寄通知（#1026 修正）**：重寄通知信走 `POST /v1/sign_tasks/email_request`，body `{ task_id, email }`，`email` 是當前待簽的簽署人（官方 1.0.13 新增，回應 `email_infos`）。舊程式打 `POST /v1/sign_tasks/resend`，那是「重送任務」（Resend a task，回應是任務編號），只有已結束的任務能用，進行中的任務 `access_info.resend` 為 `false`，一律回 `403036 task_not_accessible`。2026-08-02 的實測（task 470、471）只證明「進行中任務不能重送任務」，當時推測成「sandbox 不寄信所以 resend 不可用」，帶 `stage_setting.informable: true` 的實驗同樣是在打這個端點。依官方端點定義推定根因是端點選錯，不是沙盒的限制（本機不連沙盒，沒有重現舊錯誤的實測）。adapter 的 `resend(taskRef, email)` 已改，不再把 `task_not_accessible` 轉成「sandbox 不提供 resend」。沙盒對 `email_request` 的實際回應由部署後驗收的「點點簽沙盒：簽署連結與重寄」項目驗證，見下一節。
- Sandbox 不寄邀請信，測試時簽署人要從點點簽系統內開啟任務；正式環境預設會寄。
- Embedded signing（iframe SDK）需 Business/Enterprise 方案 + `embedded_signing` scope（見 ADR-0003），PoC 未使用。

## Webhook

- Webhook URL 在點點簽開發者後台**建立 Application 時**設定。
- ⚠️ **後台儲存 webhook URL 時會送一記空 body、無簽章 header 的驗證 ping**，endpoint 必須回 200，否則 webhook 註冊無效、之後的事件都不會送（實測踩過：ping 被簽章驗證擋掉回 401，乙方簽署事件就沒有進來）。adapter 把空 body 解析成 ping，簽署模組回 200。
- 本機開發需開通道：`cloudflared tunnel --url http://localhost:3000` 或 ngrok，把公開 URL + `/api/webhooks/dottedsign` 填到後台。
- 本機與 demo 環境各用一個 sandbox Application，兩邊的金鑰與單日失敗計數互相獨立：

  | 環境 | Application | Webhook URL |
  |---|---|---|
  | 本機開發 | 原 Application | `https://omega-unmindful-overbid.ngrok-free.dev/api/webhooks/dottedsign` |
  | demo（Cloud Run） | `rent-poc-demo` | `https://rent-poc-demo-<GCP 專案編號>.asia-east1.run.app/api/webhooks/dottedsign` |

  建立 demo Application 前，服務必須已上線，後台的驗證 ping 才拿得到 200。步驟見 `deploy/first-deploy-wizard.sh`，設定見 `docs/deployment.md`。
- demo 環境有 Basic Auth，`/api/webhooks/dottedsign` 不經過 Basic Auth，由下方的簽章驗證保護。demo 環境在 mock 模式下沒有 client secret 能驗簽，所以只回應空 body 的 ping，非空事件一律回 401。本機的 mock 模式不驗簽。
- 冷啟動風險：`min-instances=0` 時 webhook 可能打到冷啟動中的實例。點點簽的等待秒數未查到。demo 當天讓實例保持開機，指令見 `docs/deployment.md`。
- Payload 欄位：`resource_id`（= task_id）、`resource_type`（`task`）、`action_name`、`event_datetime`、`event_email`、`other_info`、`task` 等。實測值見下方 MIL-54 一節。
- 事件由簽署模組的進度推進判斷（`src/lib/signing-module/progress.ts`），合約狀態由 `src/lib/transitions.ts` 依簽署角色投影（MIL-57）：
  - `signed`（個別簽署人完成）→ `event_email` 必須等於當前簽署人，否則忽略並回 2xx。兩邊寫進資料庫時都已去前後空白、轉小寫（migration 0622），直接比相等。還有下一位時，合約依下一位的角色進入待簽狀態。最後一位簽完不改合約狀態，也不寫合約歷程。
  - `completed`（全員完成）→ 未簽者全部標為已簽，合約進入已完成。
  - `declined` → 已拒簽。
  - `voided` → 已撤回。
  - 任務結束後的所有事件都被忽略，並回 2xx。
  - ✅ 實測另有 `viewed` 事件（簽署人開啟文件時觸發），adapter 解析成「忽略」，回 200。
- 官方文件現在有 webhook 章節：`/v1.0-sandbox/docs/03-about-dottedsign-api-02-webhooks.md`。非 2xx 會在 1、2、3 分鐘後重試。
- ✅ 簽章驗證已實測確認：header 名稱就叫 **`Signature`**，值 = **HMAC-SHA256(client secret, raw JSON body) 的 hex 字串**（64 字元小寫）。adapter 的 `parseWebhook` 已按此實作。

## sandbox 實測：三位簽署人（MIL-54）

2026-11-08 實測，任務 346（三位簽署人）、347（email 含大寫）、348（拒簽）、349（經系統送簽的端對端）。非會員簽署人走官方的 Quick Sign API（下方「用 API 代簽」），因為內建瀏覽器開簽署連結時，`signature-center.sandbox.dottedsign.com` 的請求被 CORS 擋下。會員簽署人的路徑沒有測到。

| 項目 | 結果 |
|---|---|
| 三個 stage 的順序 | 等於陣列順序。下一位還沒輪到時，`share_link` 回 `400937 stage_not_acting` |
| `event_email`（非會員） | 等於簽署人 email 的全小寫。建任務給 `Mil54-Upper.Case@Example.com`，事件是 `mil54-upper.case@example.com`。簽署人與事件的 email 寫進資料庫時都轉小寫（migration 0622），所以直接比相等 |
| `completed` 的 `event_email` | 字串 `Server`，不是 email |
| `event_datetime` | Unix 秒數（整數），例如 `1794073308` |
| 拒簽原因 | `other_info.reason`。`event_email` 是拒簽的簽署人 |
| 最後一位的 `signed` 與 `completed` | `signed` 先到。`completed` 的事件時間晚 9 到 10 秒 |
| 一個 stage 兩個 `field_settings`（不同頁） | 一次 `sign` 請求簽完 |
| `Signature` header | 全部通過 HMAC-SHA256 驗證，改壞時系統回 401 |
| 建任務後的狀態 | 回應後任務先是 `draft`，約 10 秒內轉成 `waiting` |
| 簽署人帶 `verify_methods: [{ "verify_type": "email" }]` | 建任務回 `400428 invalid_verify_params`。官方文件說可用的驗證方式依方案或群組設定而定 |
| 任務 349 的端對端 | 合約走到已完成，已簽 PDF 與 Audit Trail File 都自動保存，兩個下載端點都回 200 |

**投遞順序不保證等於事件順序。** 實測投遞延遲約 5 到 30 秒，而且會亂序：`signed` 比同一人較早的 `viewed` 先到，也比任務的 `sent` 先到。兩位簽署人的 `signed` 沒有觀察到亂序，但這不是保證。如果下一位的 `signed` 先到，email 守門會忽略它並回 2xx，點點簽不會重送。這時當前簽署人會停在前一位，直到 `completed` 才一起修正。

**webhook 範例**（`signed`，已省略 `task` 欄位。實際 payload 帶完整的任務資料，含 `details` 與 `current_stage_infos`）：

```json
{
  "resource_id": 346,
  "resource_type": "task",
  "event_datetime": 1794073308,
  "action_name": "signed",
  "event_email": "mil54-c@example.com",
  "ip_address": "203.121.236.45, 15.158.247.73",
  "user_agent": "DottedSign on Other Other",
  "other_info": {}
}
```

拒簽的 `other_info`：`{ "reason": "測試拒簽原因：租金認知有落差" }`。全部事件種類還包含 `created`、`sent`、`viewed`，adapter 都解析成「忽略」。

**用 API 代簽（非會員，僅限 sandbox 測試）：**

1. 用 `GET /v1/sign_tasks/share_link` 取連結，取出 `code` 參數。
2. 之後的請求都帶 header `Code: <code>`。呼叫 `POST /v1/sign_tasks/consent` 取得 `verify_token`。
3. 呼叫 `GET /v1/sign_tasks/read?task_id=...&verify_token=...`，從 `details` 找到該位簽署人的 `field_settings`。
4. 呼叫 `POST /v1/members/signatures` 上傳簽名圖，取得 `signature_id`。
5. 呼叫 `POST /v1/sign_tasks/sign`，每個欄位帶 `field_value: <signature_id>`、`field_value_type: "signature"`。用 `/v1/sign_tasks/images` 的 `image_id` 會回 `400062 field_content_invalid`。
6. 拒簽呼叫 `POST /v1/sign_tasks/decline`，必填 `decline_option_id` 與 `reason`。

## 簽署人驗證（MIL-65、ADR-0098、#533）

簽署人驗證有兩個開關，必須同時成立才會送驗證方式給點點簽。設定方式見 `docs/deployment.md`。

- 全域開關：環境變數 `DOTTEDSIGN_VERIFY_SIGNERS` 設為 `1`。判定不從金鑰字串推斷，由部署明確設定。sandbox 不設定，正式環境上線前設定。`mock` 服務商不受這個開關限制。
- 簽署人驗證設定：環境變數 `SIGNER_VERIFICATION`，值是驗證方式的清單，元素是 `email` 或 `sms`。預設是空清單，代表不驗證。同意書與四種合約的線上簽署都讀這一份設定。

兩者合起來的行為如下。

- 空清單時不送 `verify_methods`。adapter 沒有退回 `email` 的行為。
- 設定是 `["email"]` 時，每位簽署人帶 `verify_methods: [{ "verify_type": "email" }]`。不送 `verify_source`，官方文件只在 `sms` 與 `twca_mid` 要求它。
- 設定是 `["sms"]` 時，每位簽署人帶 `verify_methods: [{ "verify_type": "sms", "verify_source": "<區碼加號碼>" }]`。號碼由送簽的人在送簽時輸入。
- 規則表保留逐席位覆寫的欄位，第一版沒有任何席位覆寫。驗證方式只有設定這一個來源。

手機號碼的規則：

- 電話與身分證字號仍不得寫入 `signers` 表。
- 簽署模組只在記憶體傳遞手機號碼，第一版支援 `sms`，不支援 `twca_mid`。
- 手機號碼不得出現在 outbox、簽署事件、稽核事件、日誌與錯誤訊息。服務商的錯誤回應帶回號碼時，簽署模組先移除再丟出。
- `verify_source` 的格式是「+區碼號碼」，例如 `+886912345678`。這是暫定寫法，前置驗證確認服務商接受的格式後，只改 `src/lib/signing-module/verification.ts` 的 `toVerifySource`。

失敗封閉：

- 「會送驗證」的定義是點點簽 adapter 且全域開關已開，或 `mock`。
- 會送驗證、設定含 `sms`，而簽署人沒有手機號碼或格式不正確時，送簽失敗，不建立任務。訊息寫簽署角色與序號，不寫姓名、email 與號碼。
- 全域開關沒開的點點簽（sandbox）不要求手機號碼，也不送驗證。
- 建立任務收到 `400428`（`invalid_verify_params`）或 `403068`（`over_verify_method_usage`）時，送簽失敗並回報原因。系統不會自動改成不驗證。
- `403068` 是驗證額度用完，和任務額度的 `403032` 分開。簽署模組在 `403068` 時呼叫 `onVerifyQuotaExhausted`。目前沒有接上通道，只記一筆 log。

建立任務的選項由呼叫者帶入，沒給的欄位不送，維持點點簽的預設。

| 選項 | 點點簽欄位 |
|---|---|
| `informable: false` | `stages[].stage_setting.informable` |
| `reminders: false` | `task_setting.forget_remind` 與 `task_setting.expire_remind` |
| `allowForward: false` | `stages[].stage_setting.forward_enable` |
| `verifyOccasion: 'read'` 或 `'sign'` | `stages[].verify_methods[].occasion` |

### 前置驗證實測表（未完成）

前置驗證必須用點點簽正式環境的測試帳號做。sandbox 不寄信，也會對驗證設定回 `400428`，測不到下列六件事。測試用開發人員自己的手機號碼與 email，不用真實共有人的資料。每次測試會用掉正式環境的用量。

在六件事全部有結果之前，電子簽署的部署設定必須保持關閉。結果寫在這張表，不放號碼、token 與 email。

| 項目 | 結果 |
|---|---|
| 1. 點點簽接受別名 email | 未測 |
| 2. 正式環境的 `informable: false` 真的不寄邀請信 | 未測 |
| 3. `sms` 驗證能建立任務，並確認 `verify_source` 的號碼格式 | 未測 |
| 4. 驗證碼確實傳到該號碼 | 未測 |
| 5. `occasion: read` 在驗證前不顯示文件 | 未測 |
| 6. 簽署紀錄檔是否含驗證結果 | 未測 |

別名被拒絕時的備案（改用申請人填的真實 email，仍用 `informable: false`）要使用者確認後才啟用。實測發現別名被當成點點簽會員時，回報主控。

## Mock 模式

- 未設定 `DOTTEDSIGN_CLIENT_ID` / `DOTTEDSIGN_CLIENT_SECRET` 時自動啟用（`isMockMode()`）。
- 送簽回假 task id（`mock-<合約id>-<亂數>`），不打點點簽。
- UI 會出現「模擬乙方簽署／拒簽／甲方完成」按鈕，走 `/api/mock/advance` → **與真 webhook 共用簽署模組的同一條路徑**，確保模擬與真接行為一致。模擬的 `signed` 一律視為當前簽署人；模擬的 `completed` 會先替還沒簽的人逐一簽完（#1793）。模擬事件也留在 `control.inbox_messages`。
- 已完成合約的「下載已簽 PDF」在 mock 模式回送簽時的 PDF 充當示意。

## 踩坑記錄

1. **pdf-lib `subset: true` + CJK 字型會缺字**。OTF（CFF outline）與 Google Fonts 的 TTF 都會壞（缺「第」「條」「簡」等隨機字）。解法：`subset: false` 全字型內嵌，`assets/fonts/NotoSansTC-Regular.ttf`（6.8MB）→ 產出的 PDF 約 4.3MB。正式版建議改用伺服器端字型子集化（fonttools pyftsubset 預先裁到常用字集）或改用支援 CJK subset 的 PDF 產生方案。
2. **PDF 大小與 API 限制**：base64 後約 5.8MB。點點簽上傳限制未實測，若被拒優先處理字型瘦身。
3. Embedded Signing 需要商業／企業方案帳戶開 `embedded_signing` scope，PoC 未使用（見 ADR-0003）。

## 真接 sandbox 檢查清單

1. 開發者後台建立 Application，取得 client id/secret，設定 webhook URL（含通道）。
2. `.env.local` 填入金鑰（參考 `.env.example`），重啟 dev server，確認 `/api/meta` 回 `mock: false`。
3. 送一張測試合約，驗證（2026-08-01 已全數完成，結論見上方各節）。送簽現在會拒絕重複的 email，所以雙方要用不同信箱，例如 `+alias`：
   - [x] 簽名框位置正確（座標單位＝PDF points 確認）
   - [x] 乙方先收到信、甲方後收到（簽署順序）
   - [x] webhook 事件名稱與 payload 形狀（另發現 `viewed` 事件）
   - [x] webhook 簽章 header 名稱與驗證方式（`Signature` ＝ HMAC-SHA256）
   - [x] 下載連結回應形狀（`data.task`，302 轉址）
   - [x] 執行中任務的 void（task 471 實測成功；⚠️ start 後立即 void 曾回 403，稍候重試即成功，疑為非同步建立的 race）
   - [x] 拒簽流程（`declined` 事件）：2026-11-08 實測，見上方 MIL-54 一節
   - [x] 重寄通知：改打 `email_request`（#1026），沙盒的結果由部署後驗收驗證；「重送任務」的 `resend` 不是這個功能
   - [x] 完成時自動保存兩份文件：2026-11-08 以任務 349 實測，`GET /api/contracts/[id]/files` 兩筆皆 `saved`，下載端點回 200。實測時檔案仍存在 `data/contract-files/`，MIL-58 之後改存 `data/sign-task-files/<簽署任務 id>/`
   - [ ] `audit_trail` 下載得到的確實是稽核文件（格式文件未載明，推測為 PDF）、把檔案刪掉後 `POST /api/contracts/[id]/files` 能補抓回來，尚未實測

## 重寄的錯誤與重試（#1026）

- 重寄對準的是平台記的「當前簽署人」。平台與點點簽的進度不同步時（例如點點簽已推進、webhook 還沒到，或反過來），`email_request` 會回 `stage_not_found`。畫面顯示中文說明，請業者重新整理頁面。
- email 以小寫比對。點點簽對非會員簽署人回報的 `event_email` 是全小寫，平台存簽署人的原值；重寄重試比對「記下的收件人」與「當前簽署人」時兩邊都轉小寫（`org.outbox.target_email` 存小寫）。送給點點簽的 email 仍是簽署人的原值。
- outbox 的重寄列記下排入時的收件人（`target_email`，migration 0330）。重試時當前簽署人已不同（原簽署人已簽完），或任務已沒有待簽方（最後一位已簽但「全員完成」的事件還沒到），這一列轉 `skipped`，不補寄：下一位已由點點簽自己通知，補寄會讓對方收到兩封。已有一列在重試、當前簽署人換人時再按重寄，這一列改對準新的簽署人。
- 點點簽限制寄信頻率（`429` 或 `request_too_frequently`），或回報寄信失敗（`mail_failed`，#1104）時，這一列直接轉 `failed`，不排入重試：重試只會再撞限制或再失敗，還會在業者不知情時多寄一封。業者稍後自己再按。
- 畫面的錯誤說明在 `src/lib/signing-module/resend-errors.ts`：`request_too_frequently`、`stage_not_found`、`task_not_waiting`、`mail_failed`。其他錯誤原樣顯示。outbox 的 `last_error` 一律存原文。
- 部署後驗收的重寄遇到 429 時記為「略過（點點簽頻率限制）」，不算失敗。遇到 `mail_failed` 時記為「略過（點點簽沙盒寄不出信（示範簽署人用保留網域），正式環境照重寄驗證清單驗）」，不算失敗（#1104，示範站 run 50607967242 的 502）。因為上一點，這兩種都不會留下會一直重試的待寄紀錄。其他失敗（例如 403、`stage_not_found`）仍讓驗收失敗，那一列會依一般規則重試，最多 5 次。

## 部署後驗收與簽完（#1026）

部署後驗收（`scripts/ci/demo-acceptance.mjs`，`docs/deployment.md` 的「部署後驗收」）有一項「點點簽沙盒：簽署連結與重寄」：確認示範站是 live 模式、簽署中的合約能取得點點簽的簽署連結、重寄簽署通知回 200（回 `mail_failed` 時記為略過，原因見上一節）。種子（#973）在重建示範資料時已向沙盒建立簽署中文件的真任務，所以這一項同時證明送簽到沙盒成功。

### 簽完到合約生效（#1059）

「簽完到合約生效」由部署後驗收的「點點簽沙盒：簽完到合約生效」驗證，在點點簽沙盒走完一份合約：送簽、每位簽署人以簽署連結簽完、網站收到完成通知、合約已完成、案件生效中。

做法與限制：

- 審閱期滿三日才能線上送簽，驗收無法在同一次執行內新建合約再簽完。種子在清空重建與 `demo-backfill` 時，替驗收專用的組織備好一批審閱期已滿、待送簽的租賃合約（`ACCEPTANCE_CONTRACT_COUNT` 份，種子在 `src/lib/demo-seed/mock-data/seed/acceptance.ts`）。驗收先接著簽「簽署中」的合約（上一次中斷的），沒有才取一份待送簽的草稿；簽完那份就用掉了。
- 驗收組織是照正式介面註冊的一般屋主組織（登入帳號 `chou@example.com`，驗證碼從 `/demo/otp` 取）。示範帳號因組織隔離看不到它；營運端帳號看得到（正式行為）。畫面沒有示範或驗收專用的標示。
- 待送簽的合約用完時，這一項判失敗（不略過），訊息寫出補法（#1188）。示範站還沒補、驗收帳號不存在時，同樣判失敗。補的做法是 `demo-backfill` workflow：只新增缺少的資料（驗收組織與待送簽合約），補到可送簽的合約有 20 份為止，已存在的資料不改、不刪，示範站上使用者自己建的帳號與組織不受影響（`docs/deployment.md` 的「補示範資料」）。可送簽的合約剩下不到 10 份時，驗收結束後會自動啟動一次補資料（#1340，`docs/deployment.md` 的「驗收資料不會用完」）。清空重建示範站是另一個選項，只在示範站沒有使用者自己的資料時用（`docs/demo-reset-runbook.md`）。
- 前置條件：「簽署連結讀得到任務編號」。它只解析「簽署連結與重寄」那一項已取得的連結，不呼叫點點簽、不同意 Quick Sign。條件是「已取得連結」，不是「上一項通過」：重寄略過或失敗時，只要連結已取得，這一項與「簽完到合約生效」照常執行（#1104）。沒取得連結，或連結讀不到任務編號時，這一項失敗，「簽完到合約生效」不執行（記為失敗，原因是前置項目沒有通過），不送簽、不用掉驗收合約。

哪些有官方依據，哪些是假設：

| 步驟 | 依據 |
| -- | -- |
| 以簽署連結的 `code` 參數放進 `Code` 標頭，取代 `Authorization`，簽署人必須不是點點簽會員，同意之後請求的 IP 必須一致 | 官方：Sign a Task for Non-Member Users（`docs/05-quick-start-scenarios-07-sign-a-task-for-non-member-users`）、各端點的 `Code` 標頭定義 |
| `POST /v1/sign_tasks/consent` 取得 `verify_token` | 官方：Consent to quick sign |
| `GET /v1/sign_tasks/read`（帶 `task_id`、`verify_token`），從輪到的 stage 的 `field_settings` 取簽名欄位 | 官方：Read a task（回應的 `details[].status` 與 `field_settings`） |
| `POST /v1/members/signatures` 上傳簽名圖，取得 `signature_id` | 官方：Create and upload a signature；2026-11-08 的實測（MIL-54）用過同一組步驟 |
| `POST /v1/sign_tasks/sign`，每個欄位帶 `field_value: <signature_id>`、`field_value_type: "signature"` | 官方：Sign a task；MIL-54 實測 |
| 兩位簽署人依序簽，通知延遲 5 到 30 秒、可能亂序 | MIL-54 實測（見上方），不是官方保證 |
| **從簽署連結的 `code`（JWT）讀任務編號** | **假設，沒有官方依據。** 官方文件沒有載明 `code` 的內容；網站的 API 又不對外提供服務商任務編號（ADR-0010）。程式依 `TASK_ID_CLAIMS` 的幾個猜測欄位名（`task_id`、`taskId`、`sign_task_id`、`resource_id`）逐一試。第一次部署後驗收以實際內容收斂成一個欄位名，再刪掉其他的 |

- 驗收只認 `sandbox.dottedsign.com` 的連結，連結不是沙盒網址就失敗，不會對正式環境簽署。
- 簽完一位後，驗收輪詢簽署連結，等網站輪到下一位才簽，不重複簽同一位；最後一位簽完後輪詢合約到「已完成」，再確認案件是「生效中」。整段最多等 30 分鐘（#1126）：前 4 分鐘每 5 秒輪詢一次，之後每 15 秒一次，逾時才判失敗。摘要「說明」欄寫出實際等了幾秒；逾時的錯誤訊息也寫等了幾秒。依據：2026-12-20 的任務 848，兩位都簽完後，點點簽自己的任務狀態停在 `waiting` 超過 18 分鐘才完成，4 分鐘不夠。
- 簽署連結與 `code` 只在驗收程式的記憶體裡。摘要與紀錄的錯誤訊息只寫步驟、狀態碼與點點簽的 `error_key`，寫進摘要前再遮掉網址與 JWT（`scrubLinks`）。
- 「從 code 讀任務編號」讀不到時，「簽署連結讀得到任務編號」失敗，不會送簽。退路是把「簽完到合約生效」改成只驗到取得簽署連結（現有的「簽署連結與重寄」已經做到），並另開票決定任務編號從哪裡來。

### 沙盒的任務額度（#1445）

- **上限：** 沙盒每 24 小時只能建立 20 個簽署任務（官方文件 Sandbox 頁的 Usage Limitation，Task「20 per 24 hours」）。上限往回算 24 小時，不是每天歸零。超過時 `POST /v1/sign_tasks` 回 403，本文是 `{"error_code":403032,"error_message":"over task usage","error_key":"over_task_usage"}`。
- **查額度的做法：** adapter 的 `taskQuota()` 呼叫任務清單 `GET /v1/sign_tasks/list?status=all&sort_type=created_at&order_by=desc&per_page=20&page=<n>`（scope `sign_tasks.general.read`，參數照官方定義：`per_page` 上限 20，回應每筆的 `created_at` 單位是秒），依建立時間新到舊翻頁，遇到超過 24 小時的任務就停。往回 24 小時的任務數是已用份數；已用到 20 份時，下一份的釋出時間是第 20 新的任務建立時間加 24 小時。不足 20 份時是現在就可以。任務缺建立時間時丟例外，不當成額度足夠。
- **沙盒還是正式環境：** `DOTTEDSIGN_API_BASE` 沒設或是 `https://api.sandbox.dottedsign.com` 時是沙盒，其他是正式環境（`src/lib/dottedsign.ts` 的 `dottedsignEnvironment`）。只有沙盒查額度；模擬簽署與正式環境回不適用。
- **額度用完時的訊息：** 建立任務收到 `over_task_usage` 時，adapter 丟 `TaskQuotaExceeded`（`src/lib/signing-module/task-quota.ts`），送簽 API 回 429，`code` 是 `task_quota_exceeded`。沙盒的訊息是「點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 04:18（台北時間）之後再送簽」；查不到釋出時間時是「點點簽測試環境每 24 小時最多送出 20 份，目前已用完，請稍後再試」。正式環境的訊息是「電子簽署服務的任務額度已用完，請聯絡平台營運者」，不寫沙盒的數字。訊息不帶點點簽的原始回應。送簽失敗時合約留在草稿，已記錄的交付日不變。
- **自動流程的門檻：** 部署後驗收與補示範資料往回 24 小時已建立的任務達到 12 份（`AUTOMATION_TASK_THRESHOLD`）時不送簽，保留至少 8 份給人用。做法與「這次沒驗」的意思見 `docs/deployment.md` 的「點點簽沙盒的任務額度」。
- **已知的限制：** 任務清單的 `status=all` 不含已刪除（`deleted`）的任務。點點簽是否把已刪除的任務算進額度，官方文件沒有寫；沙盒裡有刪除過的任務時，查到的已用份數可能少於實際，這時送簽仍可能被 `over_task_usage` 擋下，訊息照上面的寫法。

### 主動查詢補償：webhook 遺失時合約仍會生效（#1126）

網站原本只靠 webhook 的 `completed` 讓合約生效。`drain-inbox` 只重試已收到的事件，收不到的事件沒有人補。補償路徑是排程工作 `reconcile-signing`：

- 候選任務：簽署任務還在進行中、網站上所有簽署人都已簽、系統最近一次處理到這件任務超過 10 分鐘（`RECONCILE_MIN_AGE_MS`）。超過 14 天的不再查（`RECONCILE_MAX_AGE_MS`），避免永遠卡住的任務每次排程都占名額。最近一次處理是送簽，或處理完一則「已簽」事件的時間；不看簽署時間，因為服務商可能沒給，也可能是很久以前（#1793）。
- 向點點簽查：`GET /v1/sign_tasks?task_id=`（scope `sign_tasks.general.read`），看 `data.status`。`completed`、`declined`、`voided` 轉成與 webhook 相同的標準化事件；`draft`、`waiting`、`expired`、`deleted` 不改任何東西。事件時間用 `last_modified_at`（Unix 秒數）。程式在 `fetchTerminalEvent`（adapter）與 `reconcileStalled`（簽署模組）。
- 套用：事件寫進 `control.inbox_messages`，經同一份 `processInbox` 處理，不另寫一份。去重鍵是「服務商、任務編號、事件種類」，重複查到只寫一列。任務一旦結束（完成、拒簽、撤回），不再是候選；webhook 後到時被進度推進規則忽略（任務已結束），不會重複套用。
- 呼叫次數上限：每次排程跨組織合計最多查 20 個任務（`RECONCILE_SIGNING_LIMIT`），每個任務一次呼叫，最久沒動靜的先查。一筆查詢失敗不影響其他筆。
- 限制：點點簽自己的任務狀態延遲時（任務 848），主動查詢也只會查到 `waiting`，什麼都不改，下次排程再查。所以驗收的 30 分鐘等待仍然需要；補償處理的是通知遺失或投遞失敗。
- mock 與紙本服務商沒有 `fetchTerminalEvent`，不參與補償。

## 接正式環境時的重寄驗證清單

重寄改打 `email_request` 之後，沙盒是否真的寄信仍不確定（沙盒一律不寄邀請信）。接正式環境時照此驗證：

1. 前置：正式後台建立 Application，`.env.local` 改 `DOTTEDSIGN_API_BASE=https://api.dottedsign.com` 與正式 client id/secret，webhook URL 在正式後台重新設定。⚠️ 正式環境送簽消耗方案任務額度、會真的寄信，測試合約甲乙雙方都填自己的信箱（+alias 手法）。
2. 送簽測試合約，確認乙方邀請信寄達（email 通道有效是重寄有意義的前提）。
3. 按合約頁「重寄簽署通知」，驗兩件事：route 回 200 帶 `resent_to`；信箱再收到一封通知信。
