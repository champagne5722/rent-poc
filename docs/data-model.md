# 資料模型：資產、業務、案件與文件項目

這一頁給寫畫面與寫資料庫的人用。它寫實體、名稱、關係、誰讀得到，以及每個畫面要呼叫的推導函式。詞義以 [GLOSSARY.md](../GLOSSARY.md) 為準。決定的依據是 ADR-0092 到 0095、ADR-0104、ADR-0106、ADR-0111、ADR-0112。

實作狀態分三種：

| 標記 | 意思 |
| -- | -- |
| 已實作 | 程式或資料表已經有，名稱就是這裡寫的 |
| 第一步後沿用 | 現在已有，合併 migration 之後名稱不變 |
| 第二步 | 還沒有。#855 後續的工作照這裡的名稱建 |

型別與推導函式在 `src/lib/case-model/`。案件生效、刊登資格、包租與委託的有效與否、通知出租人的期限，都呼叫它們。我的待辦、六步骨幹與屋主的租賃單位頁還沒有呼叫，留給各自的畫面工作。

## 1. 層級

```
組織 ── 所有權人 ── 持有關係 ── 資產（物件、動產）
                                  │
                         物件底下有租賃單位
                                  │
                業務（程式裡的定義）→ 案件 ── 前提關係 ── 另一件案件
                                  │
                              文件項目 ── 簽署標的（合約或其他文件）── 簽署任務 ── 簽署人
```

- 資產沒有主檔表。物件與動產各有自己的表，用「資產類型加編號」指稱。
- 業務是程式裡的清單，不是資料表。新增一種業務，加一個定義檔，在 `definitions/index.ts` 加一行。
- 文件項目的狀態、骨幹步驟、被擋住與出租方式都由函式推導，資料庫不存。

## 2. 實體

### 2.1 組織與所有權

| 畫面用詞 | 資料表 | 主要欄位 | 誰讀得到 | 狀態 |
| -- | -- | -- | -- | -- |
| 組織 | `control.orgs` | `name`、`org_form`（`individual`、`family`、`corporate`）、`is_platform` | 自己的成員 | 已實作（丙段）。沒有 `kind`，也沒有 migration 內的預設組織 |
| 使用者與組織角色 | `control.users`、`control.org_memberships` | `role`：管理員、業務人員、唯讀 | 自己的組織 | 第一步後沿用 |
| 管理方的業別 | `registry.practice_entities`、`registry.practice_licenses` | `kind`：`management` 代管業、`master_lease` 包租業、`brokerage` 經紀業；`state` | 自己的組織；營運端 | 第一步後沿用 |
| 所有權人 | `registry.titleholders` 與版本、認領兩張表 | 種類、遮罩姓名或法人名稱、統一編號、代表人 | 認領的組織；其他共有人只看得到遮罩姓名與應有部分 | 第一步後沿用 |
| 組織自己的或外人 | `registry.titleholder_relations` | `relation`：`own` 組織自己的、`external` 外人 | 只經定義者函式 | 已實作（0325）。建立所有權人時一起寫 |
| 物件的持有關係 | `registry.holdings`、`registry.holding_endings`（有效的讀 `registry.live_holdings`） | 所有權人（`titleholder_id`）、`asset_type`、`asset_id`、持有的方式、應有部分、潛在應有部分、是否推定、依據、起日；另記出自所有權部的哪一列（`roster_id`、`row_no`）與哪個組織的哪個已核對節點（`org_id`、`node_id`） | 只經定義者函式；讀取函式不回組織與節點的編號 | 已實作（丁段，0072）。舊的所有權部名單對應表已移除 |
| 動產的持有關係 | `org.movable_holdings`、`org.movable_holding_endings` | 同上，來源是使用者申報 | 登記的組織 | 已實作（0319） |
| 法定代理關係、關係人 | `org.legal_representations`、`org.related_parties` | 代理人、證明的核對狀態；信託的委託人與受益人 | 所屬組織；營運端 | 第二步（資料表還沒建） |

持有的方式有四種：單獨所有、分別共有、公同共有、信託。持有關係只增不改，換人時另開一筆。

#### 組織沒有種類（丙段）

同一個組織得同時持有資產，也替別人代管（ADR-0093 決議 11、ADR-0111 決議 5）。原本看 `kind` 的地方改成下表：

| 要判斷的事 | 依據 | 在哪裡 |
| -- | -- | -- |
| 是不是平台組織 | `control.orgs.is_platform`，全系統一個 | 資料庫與 `src/lib/auth/` |
| 有沒有業者的功能 | 組織有執業主體（業者註冊時建立）。業別是否已驗證由各動作自己檢查 | `registry.org_has_practice_entity`；請求脈絡的 `hasPracticeEntity` |
| 能不能當屋主 | 任何組織都能，平台除外 | 申請的屋主端函式 |
| 一份申請以哪一方的身分讀寫 | 申請的業者那一方或屋主那一方是不是自己 | `/api/mandate-requests/[id]`、`end`、申請頁 |
| 建案件時是屋主還是業者 | 靠申請持有這個租賃單位是業者，自己的物件是屋主 | `hostRoleOn`（`src/lib/case-store/property-entry.ts`） |

- 業者不得綁定自己發出的申請（`mandate_requests_not_self`）。
- 申請清單：有執業主體的組織預設列業者那一方，帶 `?side=owner` 列自己當屋主的申請。
- `SEED_OWNER_EMAIL` 的帳號第一次建立時，建一個自己的組織並當管理員。平台組織的編號仍固定（`00000000000000000000000001`）。

#### 新增所有權人

組織的管理員用 `POST /api/titleholders` 建立組織來源的所有權人，必須註明是組織自己的（`own`）還是外人（`external`，例如出租設備的公司）。寫入函式 `registry.create_titleholder` 收 `p_now`。引用沒有帳號的第三人前，組織另外記錄第三人資料的聲明（#464）。

#### 物件的持有關係（丁段）

核對通過時，函式為對應到的所有權部列寫一筆持有關係（`registry.record_holding`）。核對、加入共有人、所有權變更、衝突個案與同意門檻都讀它。

| 題目 | 規則 | 在哪裡 |
| -- | -- | -- |
| 誰是所有權人 | 同一個組織已認領、遮罩姓名相同的謄本來源所有權人，剛好一位時沿用，否則建立新的並由這個組織認領。認領不給同意權 | `registry.record_holding` |
| 方式與應有部分 | 方式取自所有權部標頭（單獨所有、分別共有、公同共有）。公同共有不記應有部分，記潛在應有部分，依據記「未載明」。推定均等照列的標記 | `registry.holdings` 的 CHECK |
| 起日 | 原因發生日期，沒有則登記日期，再沒有則核對通過的日期（臺北日期） | `registry.record_holding` |
| 結束 | 不覆寫。節點失效（已驗證的鍵被刪掉）時新增結束紀錄 `node_lapsed`。所有權變更時留下來的共有人，舊的持有關係結束（`superseded`），帶到新所有權部的另開一筆（`carried`） | `holding_endings`、觸發器 `verified_ownership_keys_end_holdings` |
| 同一列、同一組織 | 一列最多一筆有效的持有關係，一個組織在同一份所有權部最多一筆有效的 | 觸發器 `holdings_guard` |
| 共有人同意門檻 | 分別共有照民法第 820 條第 1 項（人數與應有部分都過半，或應有部分逾三分之二）。公同共有必須全體同意，依據民法第 828 條第 3 項。所有權部有兩列以上的登記原因是信託時，另外必須全體信託受託人同意。法律沒有明文：信託法第 28 條第 2 項沒有寫出租算不算經常事務。系統定案採全體同意，理由是只會多要同意、不會少要；#209 確認後得放寬。登記原因沒填時認不出來（#484）。契約另有約定不在這次範圍 | `registry.evaluate_consent`、`evaluateConsent`；信託在 `registry.co_owner_consent_basis` |
| 資產清冊的持有摘要 | 讀有效的持有關係 | `registry.owned_property_assets` |

不在這次範圍：名單裡有多位所有權人與申請人不在名單內（#416 的名單主張）、動產的預設持有人改讀物件的持有關係、法定代理關係與關係人。

### 2.2 資產

| 畫面用詞 | 資料表 | 主要欄位 | 誰讀得到 | 狀態 |
| -- | -- | -- | -- | -- |
| 物件 | `registry.anchors` | 建號、地址、`established_at`（空值是登錄申請） | 通過核對的組織；受託的業者 | 第一步後沿用 |
| 租賃單位 | `registry.rental_units` | `anchor_id`、`label`、`unit_type` | 同物件 | 第一步後沿用 |
| 營運資料 | `org.properties` | 自訂名稱、內部備註、`archived_at`。同一個組織對同一個租賃單位只有一列未封存（`properties_one_active_per_unit`） | 自己的組織 | 已實作（0318）。沒有設備欄位，設備是放在租賃單位裡的動產 |
| 動產 | `org.movables`（類別 `org.movable_categories`，種類 `org.equipment_vocabulary`） | 種類、數量、位置（`rental_unit_id`）、使用狀態、`replaces_id`、`split_from_id` | 登記的組織；受託的管理方唯讀 | 已實作（0318、0320） |
| 出租權源 | `org.leasing_authorities` | 租賃單位、種類、是否主要、狀態、來源案件與附件二、登錄與失效時間 | 自己的組織 | 已實作（0324、0510）。附件二完成時自動登錄「轉租同意」，包租案件取消退租時重新登錄 |

#### 動產的規則

寫入與讀取都在 `src/lib/movables/`。資料庫另外守門，直接寫資料表同樣被擋。

| 題目 | 規則 | 在哪裡 |
| -- | -- | -- |
| 位置的閘 | 動產得沒有位置。放進租賃單位時，物件必須已成立，而且呼叫者組織在那裡有沒封存的營運資料。受託的業者得放自己的動產 | `movables_location_guard` |
| 預設的持有關係 | 登記時只帶入組織自己的、已核對的所有權人：謄本來源的，或組織來源記為 `own` 而且有第三人聲明的。外人（`external`）不帶入，也不讓這筆變成歸屬待確認。組織是商號，或組織自己的所有權人有人還沒有聲明時不帶入，這筆動產是「歸屬待確認」 | `registry.default_movable_holders`、`registry.titleholder_is_own` |
| 持有關係的檢查 | 一組持有關係合不合格由共用的函式判定，物件的持有關係的檢查另有 CHECK，規則與它相同。只增不改，換人時舊的結束、新的另開 | `registry.holding_set_problem` |
| 拆分與汰換 | 一件動產至多被取代一次，取代關係不得成環。拆分沿用原本的持有關係。汰換時舊位置已不能放新東西，新的那一件登記成沒有位置 | `retire.ts`、`org.movable_current` |
| 資產清冊 | 物件與動產的唯一讀取入口。物件的範圍在丙段之前是「已成立，而且自己的所有權節點已核對」。服務類的動產列出，不計入件數 | `org.asset_inventory`、`listAssets` |
| 管理方讀屋主的動產 | 委託已完成、案件生效中、屋主仍持有、同一個單位只有一份符合的委託，四件事都成立才讀得到。只讀 | `registry.on_behalf_movables` |
| 屋主讀管理方的紀錄 | 同樣的條件。只讀得到連到自己動產的修繕與已確認的點交那一列 | `registry.hosted_movable_repairs`、`registry.hosted_movable_inspections` |

#### 設備用在哪裡

| 地方 | 內容 | 什麼時候凍結 |
| -- | -- | -- |
| 合約的設備附件 | 每一列必須有 `movableId` 與 `provider`（`host` 主辦組織、`owner` 產權擁有方）。`owner` 只有租賃合約能用。草稿只能列這個租賃單位裡使用中的動產 | 合約離開草稿時（`contracts_content_freeze`，0317） |
| 點交的設備列 | 由附件複製。退租清點另記現在的那一件（`current`）或不在這個租賃單位（`notInUnit`），系統沿取代關係預填，送出時以當下的動產更新一次，選的那一件已不在就擋下。兩次點交用動產編號對照 | 點交送出時 |
| 修繕紀錄 | `movable_id` 取自所選的附件列，不接受另填。承租人與出租方報修都能選 | 建立時 |
| 刊登的設備 | 發布時由動產帶入的快照。刊登中動產變動時同步更新，因為廣告必須與事實相符（條例第 13 條第 1 項）。動產變動不更新草稿與已下架的刊登，重新發布時才帶入 | 下架時 |
| 物件列表與詳情 | 讀取時由自己的動產推導，不另存 | 不凍結 |

合約離開草稿後，`fields`、`signature_fields`、合約類型、物件與來源合約都不得改，也不得退回草稿或刪除。狀態的轉移與簽署回寫照常。

草稿送簽處理中（已開始建立簽署任務、結果還沒寫回）也不得改內容或刪除（0521、#1589）。範圍是上面的欄位、簽署方式、交付日、委託標的清單、收款帳號與簽章的執業人員。寫入時資料庫回 `CS001`，API 回 409 `contract_sending`。超過 10 分鐘沒有結果時不再擋。送簽在建立任務之前與寫回結果之前，各比對一次產生 PDF 用的內容和現在的內容。不同時送簽不成立，API 回 409 `content_changed`。任務已建立而平台沒有記下時，向服務商撤回。撤回沒有成功時，任務編號與原因留在 `org.outbox`，狀態是 `dead`，由人工處理。平台撤回的任務編號記在 `control.sign_task_reclaims`（0522、#1639），之後收到它的撤回事件時略過。10 分鐘的時限寫在 `org.sending_time_limit()`，和 `OUTBOX_STALE_MS` 相同。改席位、送簽與種子都先依編號鎖住案件的全部草稿（`lockCaseDrafts`），同一件案件有兩份草稿時不會互等。

合約送簽處理中也不得放棄案件（0527、#1664），五種合約都一樣。資料庫回 `CS001`，放棄的 API 回 409 `contract_sending`，10 分鐘的時限相同。送簽的兩次比對也鎖住案件，確認案件沒有被放棄（`src/lib/contracts/send-content.ts` 的 `verifyDraftForSigning`）。已放棄時送簽不成立，API 回 409 `case_abandoned`；任務已建立時向服務商撤回。鎖的順序是合約、案件。放棄案件只鎖案件，所以它的觸發器只讀合約，不鎖合約，兩邊不會互等。

同一件案件只能送簽目前的那一份合約（#1276、ADR-0006），判斷只寫在 `src/lib/case-store/current-contract.ts`：

| 動作 | 擋下的情況 | API 回應（409） |
| -- | -- | -- |
| 送簽 | 不是案件目前的那一份 | `not_current_contract` |
| 送簽 | 另一份在簽署中或已簽完，而這一份是目前的那一份，或目前的那一份已撤回、已拒簽、不存在（只有既有資料會有） | `other_contract_open` |
| 從已撤回或已拒簽的合約複製新草稿 | 案件有合約送簽處理中、簽署中、已簽完 | `contract_sending`、`contract_in_signing`、`contract_completed` |

送簽的兩種回應帶 `contract_id`，是使用者要去看的那一份。送簽前檢查列同一個原因並連到那一份。送簽的兩次比對、複製與刪除草稿都先鎖住案件（`src/lib/case-store/case-lock.ts` 的 `lockCase`）再判斷，所以依序進行。刪除目前的草稿後，剩下最新的草稿接替成目前的那一份；沒有草稿時案件沒有目前的合約，要從舊合約複製。

案件的任何一份合約在簽署中時，也不得放棄案件，不只看案件目前的那一份：#1276 之前，不是目前的那一份也送得出去，案件停在草稿。放棄的 API 回 409 `document_in_signing`，資料庫的同一個觸發器也擋（`CS001`）。撤回那份合約之後能放棄。撤回合約的 API 原本就不因為案件狀態不符而擋（`ignoreCaseState`），合約在簽署中、案件不是終態時就能撤回，案件是草稿時也一樣。#1664 把草稿加進動作表的 `contract.void`，讓動作表和這個行為一致。撤回附件二與不動產說明書的 API 用同一個動作，而且會看案件狀態，所以也跟著放寬：案件是草稿時不再回 404，改由文件狀態判斷。這兩種文件在簽時，案件一定在簽署中，所以能撤回的文件沒有變多；文件不在簽署中時回 409。

### 2.3 案件

| 畫面用詞 | 資料表 | 主要欄位 | 狀態 |
| -- | -- | -- | -- |
| 案件 | `org.cases` | 見下表 | 已實作 |
| 案件的標的 | `org.case_targets` | `case_id`、`org_id`、`asset_type`、`asset_id`、`rental_unit_id`（資產是物件時必填） | 已實作 |
| 前提關係 | `org.case_links` | `case_id`、`org_id`、`prerequisite_case_id`、`kind`。唯一鍵 `(org_id, case_id, kind)` | 已實作 |
| 文件項目 | `org.case_documents` | `case_id`、`org_id`、`requirement_key`、`completion_method`（`online`、`paper`、`auto`）、`subject_type`、`subject_id`。唯一鍵 `(org_id, case_id, requirement_key)` | 已實作 |
| 當事人 | `org.case_members`；主辦組織替他填的姓名在 `org.case_member_names`（0611） | `relation`、`party_id`、`valid_period`；姓名表是 `id`（成員列的編號）、`display_name` | 第一步後沿用 |
| 經手紀錄 | `org.case_custodies` | `case_id`、`org_id`、`handler_org_id`（經手的組織）、`basis`（`case_created`、`mandate_ended`、`mandate_started`、`ownership_changed`）、`basis_id`、`started_at`、`ended_at`。同一件案件最多一筆沒有 `ended_at` | 已實作（0530，ADR-0122）。目前只有 `case_created` |
| 案件資料的版本 | `org.case_record_versions` | `org_id`、`source_table`、`row_id`、`scope_id`（這一列屬於誰）、`recorded_at`、`content`（整列當時的內容） | 已實作（0532、0533，ADR-0122 決議 4）。只給前一手的紀錄用 |
| 起租前解除 | `org.before_start_cancellations` | `case_id`、`org_id`、`reason`、`sent_on`、`term_start`、`expires_on`（資料庫算）、`status`（`pending`、`agreed`、`declined`、`withdrawn`、`expired`、`interrupted`）、`interrupted_by`。一件案件最多一份等同意或已同意 | 已實作（0600，ADR-0125）。只有屋主自管的租賃案件 |
| 起租前解除的同意 | `org.before_start_cancellation_consents` | `cancellation_id`、`case_id`、`org_id`、`party_id`、`method`（`paper`）、`signed_on`、掃描檔。每位承租人一列，只增不改 | 已實作（0600，ADR-0125） |
| 起租前解除的通知 | `org.before_start_cancellation_notices` | `cancellation_id`、`case_id`、`org_id`、`party_id`、`event`（`proposed`、`agreed`）、`notification_email_id`（排進寄件匣的信）、`not_queued_reason`（`no_email`、`mail_off`）。後兩欄只有一欄有值。每次通知每位承租人一列，只增不改 | 已實作（0600，ADR-0125 決議 11） |
| 案件事件 | `org.case_events` | `type`、`from_state`、`to_state`、`payload`、`seq`（寫入順序，0630。之前的事件是空的；0631 起新事件一定有值。哪一筆發起退租有效只由 `org.case_move_out` 判斷） | 已實作。文件送簽、完成、拒簽、撤回、通知出租人與附件二的交付都有事件 |

案件裡的人的姓名不存在當事人表，也不存在成員列（0611）。

- `org.case_member_names`：主辦組織替一列成員填的姓名，主鍵是成員列的編號。只有主辦組織自己開的交易讀得到、寫得進：讀取政策要求 `app.org_id` 與 `app.home_org_id` 都是這個組織。`app.home_org_id` 只在開交易時設定（`withTx` 的 org 與 operator 脈絡）；中途把 `app.org_id` 切到案件所在組織的交易（`withCaseMemberTx`、`withCaseHandlerTx`、資料庫的定義者函式）不會跟著換，所以讀不到。這張表沒有給案件成員或同案別的組織讀的政策。案件換手之後，前一手也讀不到。
- 成員列（`org.case_members`）沒有姓名欄：同案的出租人、委託人、受託人與本人讀得到成員列。
- `control.parties.display_name`：帳號名稱，一律是 email 的 @ 前段。應用程式的連線新增當事人時由觸發器決定，改不了；代辦帳號的名稱由代辦確認的定義者函式寫入。
- 一列成員顯示什麼姓名，只由 `org.case_member_name(成員)` 決定。函式以呼叫者的身分執行，不收「讀的人是誰」的參數：

  | 誰在看 | 看到什麼 |
  | --- | --- |
  | 主辦組織自己的交易 | 自己替這一列填的姓名。沒有填時，取同一件案件自己的合約上那一方的姓名（出租人看甲方、承租人看乙方、委託人看委託人；業者那一方是公司名稱，不取）；email 更正過的，沿 `member_replaced` 事件找回更正之前的那一位再比對合約。都沒有時：承租人與共同承租人是空字串，畫面顯示「未填姓名」；自己組織的人與其他關係是帳號名稱 |
  | 別的組織、承租人端、接手的組織 | 自己那一列是自己的帳號名稱。看別人，只有自己簽過、已經完成的那份合約上寫的姓名；其他情況顯示「沒有權限看姓名」，不留空白，也不整個不列 |

- 「自己簽過的合約」依契約類型實際的兩方判斷（`org.contract_party_sides`）：租賃、包租、轉租是甲方與乙方，委託管理與委託租賃是委託人與受託人；業者那一方的 Email 欄位是代表公司簽署的人。合約上留著的其他欄位不算。讀的人在那一方的成員列要還算數（`org.case_member_live`，0610）：因為在職才代表主辦組織簽的人，離開組織之後不再算自己簽過，同案另有別的身分也一樣。對照表和 `src/lib/contract-types` 的定義由 `src/lib/case-store/contract-party-sides.test.ts` 逐類型比對。
- 簽署文件是簽的人共同的文件，上面的姓名簽的人都看得到。點交證明上承租人與共同承租人的姓名由 `org.case_member_document_name` 決定：有已經完成的合約，用合約上的姓名；沒有的（例如共同承租人），用主辦組織填的，填的對話框寫明「會印在點交證明上，簽的人都看得到」。都沒有時送簽前檢查擋下，原因附上到案件成員補填的連結；只檢查席位真的取用成員姓名的人，包租案件的承租人席位是業者公司，不檢查那一位。
- 點交證明的已簽 PDF：主辦組織照舊下載得到；其他人只有那一份證明的簽署人下載得到。用簽署人的 Email 認人，更正過 Email 的同一個人沿更正紀錄認得出來。證明簽完之後才加入的共同承租人看得到這份證明的紀錄，但沒有下載。部署前已簽的證明用同一條規則，證明與簽署人的紀錄都不改。
- 合約資料與即時預覽（`/api/contracts/[id]` 底下的每一支讀取）只給主辦組織；案件成員的其他入口不變。`src/app/api/cases/party-names-access.route.test.ts` 掃整個目錄檢查，新增的讀取入口會自動納入。
- 點交證明送簽當下的簽署人要和讀取時一致：送簽的兩個交易各核對一次（`verifyCertificateSend`），讀完之後有人改了姓名、更正了 Email 或加了共同承租人，就不送，請使用者重新確認。送簽處理中（簽署服務建立任務的期間），資料庫擋下承租人、共同承租人與姓名的改動（錯誤代碼 CS004）。
- 知道是哪一列成員時用 `CASE_MEMBER_NAME_SQL`；只知道案件與當事人時用 `CASE_PARTY_NAME_SQL`（`org.case_party_name`，可以指定關係與當時的時間）。同一個人在同一件案件有兩種關係或兩段期間時，各用自己那一段的姓名，不取最新一筆。不分案件的地方（收款帳戶的持有人與它的選單）用 `org.org_party_name`，逐列問 `org.case_member_name`；自己組織的成員，以及在自己組織的案件裡沒有成員列的人（例如離開組織的同事），回帳號名稱。
- 不是案件成員的工作人員（處理修繕、補充點交、代記確認、記催告的人）：`org.case_party_name` 只在主辦組織自己開的交易回帳號名稱，本人看自己也是帳號名稱；承租人端、別的組織與接手的組織顯示「沒有權限看姓名」。`org.org_party_name` 的帳號名稱用同一個條件，看不到時是空字串。
- 把姓名寄給人之前，要看收件人現在還有沒有資格。轉租通知的內文有次承租人的姓名與通訊地址：選收件人（`findActiveMemberIdentity`）、寫入（觸發器）與寄出之前（`notifications/dispatch.ts`）三處都問 `org.case_member_live`（0610）。排入之後才離開組織的，那封信略過不寄，案件頁顯示「收件人已不是這個案件的屋主」，業者改用書面通知。沒有合格的收件人不影響合約完成。續約時來源案件的出租人已經離開組織，擋下並說明；自營租賃的草稿（第一次出租與續約）建好之後出租人才離開的，與業者的合約送簽途中簽署人才離開的，送簽時擋下（`verifyDraftForSigning`，建立簽署任務之前與寫回結果之前各問一次）。已經送出的簽署任務不受影響：重寄與取得簽署連結只看任務現在輪到誰簽，不看他還在不在組織，要停止時由主辦組織撤回。
- 收款帳戶（`org.payment_accounts`）的持有人是當事人時，帳戶不存姓名，`holder_name` 必須是空值，讀取時問 `org.org_party_name`。持有人是其他人時沒有當事人可以問，姓名是這個組織自己打的，存在 `holder_name`。帳戶的分錄、鎖定與唯一規則看持有人是誰，不看姓名。
- 入帳的登錄者一律顯示帳號名稱（`RECORDER_NAME_SQL`）：登錄者是有帳號的人，出租人讀到的入帳要和主辦組織逐筆相同（#1591）。
- 姓名表不留版本紀錄，前一手的紀錄不含主辦組織填的姓名。
- 程式不得直接讀當事人表的名稱來顯示案件裡的人；碰姓名表的程式集中在 `src/lib/case-store/repository.ts`。`src/lib/case-store/party-name.guard.test.ts` 會檢查。
- 上線前查不出是誰填的名稱留在 `control.party_unverified_names`，網站的連線讀不到，沒有程式讀它。還原與刪除的規定見 `docs/deployment.md` 的「案件成員的姓名」。
- 對外的回應用成員列的編號（`org.case_members.id`，只在這件案件有意義），不用跨組織共用的當事人編號。目前只有成員新增與更正做到，讀取端由 #1818 處理。

`org.cases` 的欄位：

| 欄位 | 意思 | #855 之前的欄位 |
| -- | -- | -- |
| `org_id` | 主辦組織：資料放在哪個組織。誰能處理案件看 `org.case_custodies` | 相同 |
| `case_kind` | 案件種類，五個值 | 相同，加 `letting_mandate` |
| `business_type` | 經營方式：`self_managed` 自管、`managed` 代管。只有租賃案件有。識別字不改名（ADR-0111 決議 5） | 相同 |
| `state`、`state_version` | 案件狀態、樂觀鎖 | 相同 |
| `term_start`、`term_end`、`original_term_end` | 租期或委託期間；提前終止前原訂的迄日 | `lease_start`、`lease_end`、`valid_until` |
| `assignee_member_id` | 承辦人。建立案件的人是主辦組織的成員時記下。改派的畫面是第二步 | 沒有 |
| `source_request_id`、`source_inquiry_id` | 來源的申請與詢問 | 前者相同，後者沒有 |
| `property_id`、`rental_unit_id` | 第一個標的。原本要拿掉，保留的理由見下 | 相同 |
| 拿掉 | | `linked_mandate_case_id`、`linked_master_lease_case_id`、`current_contract_id`、`valid_until`、`lease_start`、`lease_end` |

`org.case_custodies` 的第一筆由 `org.cases` 的觸發器在建立案件時寫入。期間是 `[started_at, ended_at)`，不得重疊、不得有空檔，提交時檢查。只增不改，唯一能改的是把空的 `ended_at` 填上。應用程式沒有它的權限，只能呼叫 `org.handled_case_org(組織, 案件)`：組織今天是經手方時回案件所在的組織，不是時回空值。今天的經手方是還沒有 `ended_at` 的那一筆，不比時鐘；`ended_at` 不得填未來。寫入案件的交易改呼叫 `org.lock_handled_case`（0535）：回答相同，另外對那一筆取共享鎖到交易結束，所以換手和寫入一定分得出先後。上鎖的固定順序是經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈，同一類依編號。

換手之後，案件所在的組織讀不到也寫不到這件案件的任何一列：案件資料的表的 `org_isolation` 都排除 `org.handed_over(種類)`。`org` 的每張表不是關上，就是在 `src/lib/case-custody-record/coverage.ts` 寫明不關的原因。前一手讀迄日那一刻的紀錄：`GET /api/cases/handed-over`、`GET /api/cases/[id]/handed-over` 與底下的檔案。內容來自 `org.case_record_versions`，由觸發器 `zz_capture_case_record` 在每一列新增、修改、刪除時寫入。沒有留版本的表，原因也在 `coverage.ts`。兩個讀取函式另外回 `contacts`：這件案件已知的 Email 與電話（`org.case_record_contacts`，0532），只給伺服器比對並拿掉文字裡的聯絡資料，不回給瀏覽器。案件成員為此也留版本（觸發器 `zz_capture_case_contacts`），不放進紀錄。`org.outbox` 與 `org.notification_emails` 為此記下 `case_id`：信由呼叫端寫明，派送列由觸發器從信或簽署標的找（0535），換手之前排好、之後才寄出的也關上。刊登的詢問擬成交出去的合約時，那一筆關上，其他詢問照舊。前一手的物件上有交出去的案件時，`org.property_has_cases` 與 `org.property_occupied_after_handover`（0535）只回真或假：物件不能刪除，封存與新增分租單位時提醒「這個單位有人占用」。占用從簽署到結算都算，不看合約完成或屆滿了沒有。

案件成員的成員列有兩種依據（0610）。一種是本人就是當事人：承租人、共同承租人、委託人、轉租案件的屋主、代管租賃的出租人，以及來自申請的包租案件的出租人；成員列在有效期間內就算數。另一種是因為在職才被記上：自管租賃與轉租的出租人、受託人、包租案件的承租人、有席位的簽章人員（執業人員、經紀人），以及沒有來源申請的包租案件的出租人（分不出是屋主還是業者的人）；轉租案件的屋主只有一種例外：他就是所連的、沒有來源申請的包租案件記的那一位出租人時，跟著那一列照這一種；當事人必須仍是所靠的那個組織的成員，成員列才算數。所靠的組織看記上當時：席位看是哪個組織派的（`registry.case_seat_basis`，成員列寫入的同一個交易由觸發器記下，執業主體之後改歸屬不影響已經記上的席位），其餘看成員列所在的組織。分不出是誰派的（沒有席位欄的簽章關係、派的組織和執業主體所屬的組織對不起來、執業主體改過歸屬的舊席位）一律不算數；草稿的合約重新指派一次就會有依據。指派的 route 在寫入的交易裡先以 `registry.hold_own_practice_entities` 確認執業主體現在仍屬於自己的組織並鎖住，和審核台改歸屬分得出先後。

判斷在讀取當下，不改成員列，規則只在 `org.case_member_staff_org` 一處。資料庫的讀取政策經 `org.case_relations_of_current_party`；應用程式查某個人的關係時用 `src/lib/cases/member-live-sql.ts` 的片段，兩邊都問 `org.case_member_live`。`org.case_member_live` 回答之前先握住靠到的那筆組織成員資格到交易結束，讀取與寫入都握：一個交易裡不會前一句讀得到、後一句讀不到，移除成員要等它；讀到一半真的看不到的資料（換手、關係結束），回應和不存在相同。案件成員寫入別的組織資料的入口（`withCaseMemberTx`）用 `org.lock_case_relations_of_current_party`，是同一個判斷，另外回案件所在的組織。指派簽章席位（合約的簽章人員、經紀人）都先經 `registry.hold_own_practice_entities` 鎖住執業主體並核對歸屬，對不上就拒絕，原本的席位不動。新增查成員資格的函式或政策時必須經同一個判斷，`src/lib/pg/case-member-staff-gate.guard.test.ts`（資料庫）與 `src/lib/case-store/member-relations.guard.test.ts`（應用程式）會檢查。查不到依據、要人核對的成員列由 `registry.case_member_basis_review()` 列給平台營運者，審核台的畫面還沒有接。

人員身分動資料只有一個入口（0610，議題 #1789）。請求的身分是在另一個交易查的，查過之後可能已經被移除或改了角色，所以動資料的交易自己再確認一次。`withTx` 的人員脈絡在型別上必須帶當事人與請求當下的角色（`toDbContext(rc)`、`memberContext(actor)`），開頭呼叫 `control.hold_org_membership`：不是成員、或角色和請求當下不同就拒絕（對外 401，重新整理後照新的身分），否則握住到交易結束。握住用交易層級的共用 advisory lock，彼此不等，也不寫任何列；刪除成員資格與改角色的觸發器拿同一把鎖的獨占，所以移除與改角色要等進行中的動作結束，成立之後的動作一律被拒絕。移除成員與改角色的交易改成先依編號鎖住全部管理員的列再確認，兩位管理員同時互相移除或降級只有一個成立。這把鎖排在固定順序的最前面（成員資格、經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈）。

不確認成員資格的組織交易只能由 `src/lib/pg/with-tx.ts` 的明確入口開出脈絡：`systemWork`（排程、派送、服務商回報）、`unattendedOrg`（沒有人員身分的組織範圍工作）、`joiningOrg`（成員資格在這個交易裡建立）、`ownSession`（登入紀錄）、`settledWork`（已成立的工作）。自己寫的常值、轉交的脈絡、呼叫別名都編不過，執行期也被拒絕；用到這些入口的檔案在 `src/lib/pg/org-membership.guard.test.ts` 逐檔登記理由。測試直接準備資料用 `src/lib/pg/test-tx.ts`，正式程式不得引用它或任何測試檔。

分成好幾個交易的動作以第一次提交為成立點：送簽、撤回、重寄、補抓已簽文件（含下載時的當場補抓）是排入的交易提交時，修繕匯出是準備紀錄提交時，屋主確認代填資料是確認的交易提交時（之後的轉送謄本是它的收尾，沒轉成時再確認一次就補送）。成立之後的認領、服務商回報、結果寫回與收尾用 `settledWork`，不因為經手人被移出組織而中斷或少紀錄；經手人的下一個新動作在它自己的第一個交易被拒絕。

不屬於案件、但接手的組織會放進資料所在組織的列，記下是誰放的，空值代表資料所在的組織（0532）：`org.contract_layout_diagrams.uploaded_by_org_id`、`org.payment_accounts.registered_by_org_id`、`org.receipt_confirmations.recorded_by_org_id`，以及 0535 加的 `org.consent_records.recorded_by_org_id` 與 `org.repair_internal_notes.author_org_id`。別的組織上傳的圖對前一手關上。收款帳戶兩邊都只讀得到自己登錄的，以及自己今天經手的案件用過或設為預設的（`org.handed_over('payment_account')`，0535）。告知同意與修繕的內部備註，兩邊各自只讀得到自己寫的，寫的組織由觸發器核對，不能填別人。入帳與預設帳戶只能用今天的經手方登錄的帳戶，或這件案件用過的帳戶（`org.account_usable_for_case`）。入帳的去重鍵與「一位持有人一個現金收取帳戶」的唯一鍵都含這個欄位。`org.payment_accounts.locked_at_handover` 在填 `ended_at` 時由觸發器寫入：離開的經手方登錄、這件案件的分錄用過或設為預設的帳戶，之後不得改持有人與遮罩識別。

經手過、今天不再經手的組織仍持有這個租賃單位時，`registry.unit_case_facts` 只回「有人占用」（狀態固定、迄日空值）。`registry.write_back_on_case_end` 不寫回它的動產（0534）。

`org.cases.rental_unit_id` 與 `property_id` 保留成「第一個標的」。申請來源的守門與跨組織的鏡像都依賴它，拿掉要重寫 0085 的守門，這一次不做。呼叫端不必寫兩次：資料庫的觸發器由它寫進 `case_targets`，委託管理案件的標的跟著委託標的清單走。一件案件有多個標的時，讀 `case_targets`。

`registry.case_terms` 是案件狀態與期間的鏡像，含所有組織，只有觸發器寫入。`terminated_on`（終止日）與 `handed_back_on`（退租點交完成日，台北日期）由發起與取消退租的案件事件、退租點交紀錄帶入（0514），只用來算期間重疊的終點。期間不得重疊、前提是否生效、刊登資格與自動下架都讀它。應用程式沒有它的權限，只能呼叫定義者函式。

`case_documents` 不存標題、步驟、必要與否與狀態。前三項由業務定義帶出，狀態由函式推導。

### 2.4 合約、文件與簽署

| 畫面用詞 | 資料表 | 主要欄位 | 狀態 |
| -- | -- | -- | -- |
| 合約 | `org.contracts` | `contract_type`（同五種案件種類）、`status`、`fields`、`signing_method`、`review_delivered_on`、`changed_after_delivery_on`、`derived_from` | 已實作，含 `letting_mandate`。`changed_after_delivery_on` 是記錄過交付日之後，`fields` 最後一次改動的台北日期，由觸發器寫，交付日不得早於它；NULL 是沒有下限：還沒記錄過交付日，或這個欄位出現之前就存在的草稿。不改內容就把有交付日的草稿清成空值，觸發器擋下（#1312）。`signing_method` 是 `online`、`paper` 或 NULL。NULL 是還沒選，新草稿（含複製的）都是 NULL，還沒選不得送簽（#1137）。送簽後不得改寫的觸發器見 #855 乙段 |
| 位置格局示意圖 | `org.contract_layout_diagrams`；編號在 `org.contracts.fields.layoutDiagramId` | 主辦組織（RLS）；契約的讀者經 `GET /api/contracts/[id]/layout-diagram` | 已實作（0520，#1337）。一份契約一張，只存重新編碼過的 JPEG（長邊 2000 像素以內），建立後不得改寫。編號只有伺服器寫。還有契約引用、或前一手的紀錄裡的契約引用時資料庫擋刪除（0532）；契約引用別的組織或不存在的圖時資料庫擋寫入。出租一部分時印在契約書最後一頁 |
| 非合約的簽署文件 | `org.documents` | `document_type`（`sublease_consent`、`property_disclosure`）、`source_contract_id`、`field_values`、上傳的檔案 | 已實作。送簽後不得改寫，由觸發器擋下 |
| 共有人同意 | `org.consent_sign_requests`、`org.co_owner_consents` | 每位共有人一個簽署任務 | 第一步後沿用 |
| 簽署任務、簽署人 | `org.sign_tasks`、`org.signers` | `subject_type`、`subject_id`；順序、角色、狀態、簽署日 | 已實作，`subject_type` 有 `sublease_consent` 與 `property_disclosure` |
| 轉租通知 | `org.sublease_owner_notices` | `notified_on`、`notice_method`、憑證 | 第一步後沿用 |
| 附件二的交付 | `org.sublease_consent_deliveries` | `contract_id`、收件人、產生的時機、連結碼的雜湊與期限、第一次下載時間 | 已實作（0420，#1053）。每位承租人與共同承租人各一份。平台不寄信或沒有可寄的 email 時，由主辦組織取得連結轉交。算不算數由 `org.sublease_consent_delivery_valid` 判斷 |

### 2.5 申請、刊登與營運

| 畫面用詞 | 資料表 | 誰讀得到 | 狀態 |
| -- | -- | -- | -- |
| 申請 | `registry.mandate_requests`，`kind`：`management`、`master_lease`、`letting_mandate` | 屋主的組織與收到申請的業者 | 已實作 |
| 刊登、公開刊登 | `org.listings`、`control.published_listings` | 刊登者的組織；前台只讀公開刊登 | 已實作。`source_case_id`、`broker_employment_id`、`broker_confirmed_at` 在發布時寫入 |
| 刊登照片 | `org.listing_photos`、`control.published_listing_photos` | 刊登者的組織；前台只讀照片編號與順序 | 沿用（#866，ADR-0114） |
| 詢問 | `org.listing_inquiries` | 刊登者的組織 | 第一步後沿用 |
| 修繕、點交 | `org.repair_records`、`org.inspection_records` | 主辦組織；案件成員依關係 | 第一步後沿用 |
| 應收期別、押金台帳 | `org.receivable_periods`、`org.deposit_ledgers` | 主辦組織；案件成員依關係 | 第一步後沿用 |

## 3. 誰讀得到案件

| 讀的人 | 讀得到 | 讀不到 |
| -- | -- | -- |
| 主辦組織 | 案件的全部內容 | 別家業者的案件 |
| 屋主的組織 | 自己是當事人的案件、文件項目與進度 | 業者的內部備註 |
| 屋主，對轉租案件 | 業者名稱、轉租期間、通知日期。通知之後加轉租通知的四項：轉租範圍、期間、次承租人姓名與通訊地址 | 轉租契約全文；次承租人的電話與 email；租金與押金。次承租人的通訊地址只能透過轉租通知讀到，清單與合約都讀不到 |
| 屋主，對業者的刊登 | 業者憑包租或委託租賃案件刊登在自己租賃單位上的刊登（刊登中與已下架，草稿不算）的公開欄位，唯讀 | 案件、申請與業者組織的編號；標的位置座標；照片檔案；指定的經紀人 |
| 前提案件屬於別家業者時 | 只有「前提已生效」與否 | 前提案件的內容與業者的資料 |
| 居間的經紀業者 | 這一件租賃案件的簽章任務 | 租賃案件的其他內容 |

跨組織的讀取只經定義者函式。函式在資料庫裡算出結果，不把別的組織的列交給呼叫的組織。屋主讀轉租通知的四項用 `org.owner_sublease_notice`（#1025）。屋主讀業者在自己租賃單位上的刊登用 `registry.owner_visible_listings`（#1024，0331）：誰能看這筆刊登只有 `registry.listing_viewer_is_owner` 一個判斷，列表與詳情都經過它。是不是屋主：刊登憑據的案件來自屋主組織送出的申請，或看的人是案件的 lessor、mandator、owner 成員；兩條路徑都不看案件是否已結束，唯一的門檻是看的組織現在仍在該租賃單位上有物件，所以委託或包租結束後仍讀得到已下架的刊登。其他一律讀不到。

業者讀別的組織造成的流動狀況用 `registry.unit_outside_flow`（#1114，0470），是上一段的反方向，範圍有兩項，都只回狀態碼，讀取範圍不因此擴大。只問呼叫者持有的租賃單位（`registry.org_holds_unit`：自己登錄的，或因為有效的委託而看得到的），委託結束後讀不到。一、已出租（`rented`）：單位上有別的組織主辦的租賃案件或包租案件，生效中或退租中；草稿、簽署中、結算中與已結束的不算，也不說是租賃還是包租。二、屋主的刊登（`listed`）：單位上有別的組織自己公開中的刊登（來源案件是空值）；草稿與已下架的讀不到，業者憑案件刊登的不算。兩者並存時回 `rented`。不回案件編號、主辦的組織、當事人、期間、金額與刊登的內容；讀不到、不存在與沒有狀況的回應相同（沒有那一列）。流動狀況的推導只有 `deriveFlowStatus` 一個函式，自己讀得到的案件與刊登和這兩種狀態碼都進同一處。

## 4. 五種業務

案件種類的值、名稱與法定契約：

| `case_kind` | 畫面用詞 | 契約 | 主辦組織要有的業別 | 從哪裡開始 | 標的 |
| -- | -- | -- | -- | -- | -- |
| `lease` | 租賃案件 | 住宅租賃契約書 | 自管：無，屋主的組織。代管：`management` | 直接建立 | 一個租賃單位 |
| `management` | 委託管理案件 | 租賃住宅委託管理契約書 | `management` | 委託管理申請 | 多個租賃單位 |
| `master_lease` | 包租案件 | 住宅包租契約書 | `master_lease` | 住宅包租申請 | 同一物件的一個以上租賃單位 |
| `sublease` | 轉租案件 | 住宅轉租契約書 | `master_lease` | 直接建立 | 一個租賃單位 |
| `letting_mandate` | 委託租賃案件 | 房屋委託租賃契約書 | `brokerage` | 委託租賃申請 | 一個租賃單位 |

同一個租賃單位上，委託管理、包租、委託租賃各自的期間不得重疊，跨組織成立。續約得在到期前先簽好，起日接在舊的迄日之後。送簽前先檢查，資料庫在案件離開草稿時再擋一次（`case_terms_no_overlap`）。租賃案件與包租案件的期間也不得並存，跨組織成立（`case_terms_lease_master_overlap`，0326）：屋主自管或代管的租約，不得和同一個單位上的包租期間重疊。轉租不受這一條限制，它必須連到生效中的包租案件。

兩件租賃、兩件轉租的期間也不得重疊，跨組織成立（0514，#1605）：同一個單位，或同一個物件的整戶與其中一個分租單位。分租單位彼此不比對。租賃、轉租與包租佔用期間的終點，是租期迄日、終止日、退租點交完成日中最早的一天，含當天；隔天起能再送簽（房子已經交還，或今天還沒過終點時；終點已過而沒交還的規則見下面「終點已過而房子還沒點交歸還時」一段）。取消退租讓終點延後，延後的那一段已有別的契約時擋下。已經佔著期間的案件只改狀態時不重新檢查。四組規則寫在 `registry.find_overlapping_terms`，送簽前檢查（`registry.case_term_overlap`）與資料庫的守衛共用，說明是同一句。

終點已過而房子還沒點交歸還時，原承租人視為還在用（0540 到 0542，#1705）。條件是租賃或轉租案件仍是生效中或退租中、沒有退租點交完成日、終點早於今天（台北），判斷寫在 `registry.holdover_range`。這時從終點的隔天起一直佔著，兩件租賃、兩件轉租的比對多回 `holdover`，說明寫「原租約已到期或終止，房子還沒點交歸還」。同一個主辦組織內，同一位承租人不擋自己（`registry.same_tenant`）；他在同一個單位已有之後簽完的案件時，前一件只佔到那一件起日的前一天。別的組織的案件不比對承租人，一律擋下。已經佔著期間的案件不因為這條規則被擋。完成退租點交，或登錄催告後推進到結算中，就能再簽。承租人是誰存在鏡像 `registry.case_lessee_parties`：每一件租賃或轉租案件現在的承租人，加上更正 Email 之前的同一人，不含共同承租人，只有當事人編號，由 `org.case_members` 與更正事件的觸發器維護，應用程式沒有權限。

包租案件也算還沒歸還（0550，#1710），租賃與包租之間、包租與包租之間用同一份規則：整戶與分租單位互相擋，分租單位彼此不擋，包租涵蓋多個單位時逐一判斷。同一個主辦組織的兩件包租是同一家業者，不擋自己的續約；租賃與包租之間沒有同一方的例外。出路多一條：期滿的包租由屋主結束此案件。期間真的重疊時，這兩種仍只比對同一個單位。包租與轉租不比對。

送簽處理中的案件也佔著期間（0522，#1639），叫暫時佔用，存在 `registry.case_term_holds`：一次送簽在一個租賃單位上一列，期間取自這次要送的合約欄位。`org.outbox` 寫入「送簽處理中」的同一個交易，觸發器先鎖住案件的全部物件，再比對，沒有重疊才登記；有重疊時整個交易回滾，不寫送出佇列，也不呼叫簽署服務商。登記之後內容與時間都不再改（0523）。送簽成立、失敗或被拒絕時刪除那一次的登記；中斷時，超過 `org.sending_time_limit()`（10 分鐘）不再算數。同一件案件自己的暫時佔用不擋自己。送簽前檢查只比對，不登記。取消退租延後的那一段也比對暫時佔用。應用程式沒有這張表的權限。

裝修（`renovation`）只留位置，沒有定義。

包租案件的標的在建案時由平台帶入：業者選的租賃單位，加上來源申請在同一個物件的其他租賃單位（申請現在對它有效，而且這份申請沒有別的未放棄的包租案件涵蓋它）。申請含的別的物件各自建一件（ADR-0116）。

### 4.1 狀態與骨幹步驟

| 狀態 | 值 | 租賃、包租、轉租 | 委託管理、委託租賃 | 骨幹步驟 |
| -- | -- | -- | -- | -- |
| 草稿 | `draft` | 有 | 有 | 建立、確認當事人、準備合約與文件 |
| 簽署中 | `signing` | 有 | 有 | 簽署 |
| 生效中 | `active` | 有 | 有 | 進行中 |
| 退租中 | `move_out` | 有 | 無 | 結束 |
| 結算中 | `settling` | 有 | 無 | 結束 |
| 已結案 | `closed` | 有 | 無 | 結束 |
| 已終止 | `terminated` | 無 | 有 | 結束 |
| 已到期 | `expired` | 無 | 有 | 結束 |
| 已放棄 | `aborted` | 有 | 有 | 結束 |

草稿依下表分成三步，由上往下比對：

| 步驟 | 條件 |
| -- | -- |
| 建立 | 還沒有標的 |
| 確認當事人 | 當事人沒填齊、出面的人沒有授權，或共有人同意沒達門檻 |
| 準備合約與文件 | 其餘 |

生效之前的狀態由 `deriveContractingState` 判斷，只看「準備合約與文件」步驟的必要項目：

| 必要項目的情況 | 案件狀態 |
| -- | -- |
| 任何一項在簽或已完成 | 簽署中。另一項被拒簽或撤回時也一樣 |
| 沒有任何一項在簽或已完成 | 草稿 |
| 全部完成 | 由 `checkActivation` 判斷能生效 |

共有人同意書屬於「確認當事人」步驟。它送簽時，案件仍是草稿。

#### 包租案件的結束

包租案件和租賃、轉租一樣，經過退租中、結算中，再到已結案。租期已過，而且沒有進行中的轉租案件時，屋主能照 `GLOSSARY.md` 的「結束此案件」直接結案。

這和 #587 提案第 5.1 節不同，提案寫的是已終止與已到期。主控 2026-12-18 定案不採提案，理由如下：

- 包租契約是租約，有押金與點交。
- 包租契約是租約，退租時要點交。點交證明由包租業的專任管理人員簽章（ADR-0051 的 2026-11-29 修訂，租賃住宅市場發展及管理條例第 32 條第 1 項第 4 款）。直接終止會跳過點交。
- ADR-0111 重設資料庫時，已定案的業務規則照留。「結束此案件」是其中一條。

期滿或提前終止的原因記在發起退租的案件事件（`move_out_started` 的結束原因，#1038），結束時寫進租賃單位的履歷。屋主與包租業者之間的押金與結算在平台外處理，所以包租案件沒有押金結算單與退還押金證明，既有的 `decideClose` 不用改。條例第 32 條第 1 項第 6 款的退還押金證明，用在包租業者退還次承租人押金的轉租案件。

包租結束時，轉租案件照 ADR-0104 決議 4 與 `src/lib/master-lease-validity/` 的規則處理。

#### 起租前解除（#1561，ADR-0125）

租約簽完、起租日還沒到，屋主送出，每一位承租人與共同承租人都同意後，案件從生效中直接結案。目前只有屋主自管的租賃案件、紙本同意，而且帳上沒有還沒沖銷的分錄。

- 能不能送出與同意，由資料庫函式 `org.before_start_cancellation_blocker` 判斷，回傳擋下的原因。
- 期限是送出後 7 天，或起租日前一天，先到者。等同意期間登錄入帳、送出入住點交或案件離開生效中時，由觸發器自動結束。每日的計時器 `before_start_cancellation_expiry` 把過期的標成已失效。
- 現任承租人由資料庫函式 `org.before_start_cancellation_tenants` 判斷，看有效期是否已結束，等鎖的期間才加入的人也算。程式與觸發器共用。
- 送出與完成時各通知每一位承租人。沒有收到的人與原因，由 `src/lib/before-start-cancellation/notices.ts` 從通知與寄件匣算出，不另存狀態。
- 解除時全部應收期別改 `cancelled`。結案事件的 `endSource` 是 `before_start_cancellation`，沒有這份已同意的解除時，資料庫不收這個事件。
- `registry.case_terms.terminated_on` 寫解除日，早於起租日，所以這件案件不佔用任何一天。

#### 委託管理案件與委託租賃案件的結束

委託管理案件與委託租賃案件用同一套規則結束：

| 結束方式 | 誰、什麼時候 | 寫入 |
| -- | -- | -- |
| 到期 | 委託期間最後一天的隔天，每日的計時器 `mandate_expiry` 自動轉成已到期。業者不用操作 | 案件事件 `expired`，payload 是委託期間的最後一天 |
| 終止 | 主辦組織的管理員或委託人，在生效中時用 `POST /api/cases/[id]/terminate`，必須填 1 到 200 字的原因。立刻生效，沒有終止日 | 案件事件 `terminated`，payload 是原因 |

兩種結束都在同一個交易關閉受託人在連結案件的成員有效期、站內通知屋主，並寫回下一節的資產。委託租賃案件結束時，經紀業者憑它的刊登下架（ADR-0106 決議 9）。

委託租賃到期自動轉換是 #1039 照法律題的做法定的。法律沒有明文規定委託租賃期滿的效果：

- 民法的委任（第 528 條起）沒有類似租賃第 451 條的默示更新。
- 不動產經紀業管理條例第 21 條第 1 項規定，經紀業與委託人簽訂委託契約書後才得刊登廣告。

所以委託期間過後由計時器轉成已到期，刊登同時下架，最不會讓經紀業者在沒有委託時刊登。要繼續委託時，雙方另簽新的委託租賃案件。終止的依據是民法第 549 條第 1 項：委任的任何一方得隨時終止。

#### 結束時寫回資產的內容

清單寫在業務定義的 `writeBacks`。刊登資格在案件離開生效中時就失去，所以刊登在同一個交易下架，不等到已結案（`case_terms_unlist`）。包租期滿而案件還沒退租時，由每日的計時器下架。轉租同意的權源在包租案件離開生效中或被放棄時，由觸發器在同一個交易失效（`cases_lapse_sublease_consent`）；取消退租時重新登錄（見 4.4 的「包租案件」）。履歷與動產狀況由觸發器在案件轉成已結案、已終止或已到期的同一個交易寫回（`registry.write_back_on_case_end`，migration 0401，#1038）：

- 履歷寫進 `registry.rental_unit_history`，案件的每個租賃單位一筆。結束原因是到期、提前終止（附原因文字）、續約、起租前解除（沒有起租，期間是原本約定的那一段；由觸發器 `rental_unit_history_before_start_cancellation` 改寫，0600）、屋主記錄結束此案件、移交生效，或沒有記結束原因。案件有有效的發起退租時，結束原因、原因文字與迄日都採它記的內容，不看從哪個出口結案；沒有時才記屋主結束或移交生效。誰從哪個出口結案，另外留在結案事件與稽核 `case.release`（migration 0631，#1784）。租賃案件的結束原因與案件的「結束的來源」值相同，但規則有兩處：案件詳情與列表讀 `org.case_end_source`，履歷由 `registry.write_back_on_case_end` 自己對照（migration 0481，#1556）。改來源的值或對照時，這兩處必須一起改。結案事件記 `endSource`，走退租結案時取自發起退租那一筆；續約由 #1557 寫入。`before_start_cancellation` 由起租前解除寫入（0600，#1561）。經 `registry.rental_unit_history_for` 讀：自己登錄這個單位的組織（屋主）看全部，其他組織只看自己主辦的案件。業者因為申請而看得到這個單位時，也只看自己主辦的，看不出別家業者有沒有（ADR-0106 決議 3，migration 0513，#1576）。別的組織填的結束原因文字，只給屋主是當事人的四種業務（租賃、包租、委託管理、委託租賃）。轉租與日後新增的業務回空值，業務、期間、結束日與結束原因的類別照回：屋主不是轉租契約的當事人（ADR-0112 決議 8，#1470）。包租結案後業者讀不到房子，從自己主辦的案件讀履歷：`GET /api/cases/[id]/case-history`，只給主辦組織。
- 動產狀況只在已結案時寫：退租點交每一列的狀況寫到對應動產的狀況備註。屋主提供的動產寫在屋主的組織。

已放棄的案件不寫回。

| 值 | 內容 | 業務 |
| -- | -- | -- |
| `case_history` | 租賃單位的履歷多一筆：業務、期間與結束的原因 | 五種都有 |
| `movable_condition` | 退租點交記下的狀況寫到對應的動產 | 租賃、包租、轉租 |
| `sublease_authority_lapsed` | 包租業者的「轉租同意」出租權源失效 | 包租 |
| `listing_unlisted` | 主辦組織在這個租賃單位的刊登下架 | 包租、委託租賃 |

### 4.2 文件項目

| `requirement_key` | 名稱 | 步驟 | 必要 | 什麼時候有 | 簽署人 |
| -- | -- | -- | -- | -- | -- |
| `<種類>.co_owner_consent` | 共有人同意書 | 確認當事人 | 是 | 標的有多位所有權人。轉租案件沒有 | 每位共有人各一份 |
| `lease.property_disclosure` | 不動產說明書 | 準備合約與文件 | 是 | 仲介成交 | 依序：經紀人、出租人、承租人 |
| `lease.contract` | 住宅租賃契約書 | 準備合約與文件 | 是 | 一律。說明書完成後才得送簽 | 簽章分流規則 |
| `management.contract` | 租賃住宅委託管理契約書 | 準備合約與文件 | 是 | 一律 | 簽章分流規則 |
| `master_lease.contract` | 住宅包租契約書 | 準備合約與文件 | 是 | 一律 | 簽章分流規則 |
| `master_lease.sublease_consent` | 出租人同意轉租範圍、租賃期間及終止租約事由確認書 | 準備合約與文件 | 是 | 一律 | 出租人 |
| `sublease.contract` | 住宅轉租契約書，附上一列的已簽副本 | 準備合約與文件 | 是 | 一律 | 簽章分流規則 |
| `sublease.lessor_notice` | 通知出租人 | 進行中 | 否 | 一律。案件生效後 30 日內 | 不必簽 |
| `letting_mandate.contract` | 房屋委託租賃契約書 | 準備合約與文件 | 是 | 一律 | 簽章分流規則第 15 列：委託人、受託人、經紀人 |

租賃、轉租、委託管理與委託租賃的契約，線上送簽前要滿三日的審閱期。委託租賃的範本未審閱，寫範本前核對內政部原檔。

狀態有七種：

| 值 | 畫面用詞 | 什麼時候 |
| -- | -- | -- |
| `blocked` | 被擋住 | 前提案件還沒生效。或者內容與審閱期都完成，但當事人還沒確認，或同案件的說明書還沒完成。或者案件還沒生效，通知出租人還不能寄 |
| `todo` | 待準備 | 沒有草稿、內容沒填完、沒有交付日，或上一份已拒簽或撤回 |
| `in_review` | 審閱期中 | 線上簽署，交付後未滿三日。包租契約沒有審閱期 |
| `ready` | 待送簽 | 能送簽 |
| `signing` | 簽署中 | 已送簽 |
| `done` | 已完成 | 簽署標的已完成 |
| `not_applicable` | 不適用 | 案件條件改變，或案件已放棄 |

每個項目另回 `reason`，畫面用它寫下一步，例如可簽日或擋住它的前提。

### 4.3 前提關係

| `case_links.kind` | 被擋住的案件 | 前提案件 |
| -- | -- | -- |
| `managed_under` | 代管的租賃案件 | 委託管理案件 |
| `sublet_under` | 轉租案件 | 包租案件 |
| `brokered_under` | 仲介成交的租賃案件 | 委託租賃案件 |

「已生效」要三件事都成立。狀態是生效中，期間的最後一天還沒過，前提案件涵蓋同一個租賃單位。沒有迄日時，委託管理仍有效，包租與委託租賃視為無效。

### 4.4 簽約的流程（#855 第二步的做法）

#### 包租案件

1. 草稿填契約書、附件一與附件三。附件二由契約書帶出，使用者不填。立約日只有紙本簽署要填：範本 v5 起，線上簽署的簽約日是租賃雙方完成電子簽署之日，契約書與三份附件都寫這一句，不印業者填的日期；紙本簽署的契約書與三份附件印業者填的同一天（#1315）。範本 v4 的草稿照舊一律要填立約日。
2. 送簽時，契約書與附件二同一個動作送出。任何一份有缺漏，兩份都不送。
3. 契約書送出之後附件二才送。附件二送失敗時，契約書照常進行，案件頁能單獨重送附件二。送出的人在文件頁看到原因與下一步。
4. 兩份都完成，案件才生效。

附件一與附件三的簽名框由平台放置，位置固定，使用者不用拖曳。契約本文的簽名框仍由使用者放置。

附件二已完成、契約書被拒簽後重送時，內容沒有變就沿用原本那一份。內容變了，案件先回草稿，附件二另建一份重簽。

附件二送簽處理中，不得放棄案件（0528、#1667）。業者單獨重送附件二，和跟著包租契約書一起送出，規則相同。資料庫回 `CS003`，放棄的 API 回 409 `sublease_consent_sending`，超過 10 分鐘沒有結果時不再擋。送簽在建立任務之前與寫回結果之前，各鎖住案件，再確認下列事項（`src/lib/case-documents/sublease-consent.ts`）。不成立時送簽不成立；任務已建立時向服務商撤回。

| 要成立的條件 | 不成立時的代碼 |
| -- | -- |
| 案件沒有被放棄 | `case_abandoned` |
| 來源的契約書仍是案件目前的那一份，而且在簽署中或已簽完；系統存的內容和 PDF 印的相同（#1672） | `consent_source_changed` |
| 這一份還是草稿，而且案件沒有任何一份附件二在簽署中（#1673） | `consent_already_sent` |

單獨重送的 API 回 409 與代碼。和契約書一起送簽時，契約書已經送出，所以 API 回 200，另帶 `consent_failure`（說明）與 `consent_failure_code`；其他原因是 `consent_unsent`。

兩個人同時重送附件二時只成立一份。重送一開始就鎖住案件，後到的那一位沿用前一位備好的草稿，不另建一份。附件二送簽處理中時，新的契約書也不能送簽，因為送簽會改寫附件二的草稿；回 409 `consent_not_sendable`，請人稍後再試。#1673 之前的舊資料可能有兩份附件二在簽署中：案件詳情的同一列先給較早那一份的撤回，撤回之前不能重送。案件的任何一份附件二在簽署中時，也不得放棄案件，不只看目前的那一份。

附件二送簽的鎖順序是合約、案件、附件二：先鎖案件，再看附件二的狀態，而且讀附件二時不鎖它。簽署結果與撤回的順序相反，先鎖附件二，再寫案件。它們只碰已經離開草稿的附件二，送簽看到不是草稿就立刻結束，不等附件二的鎖，所以兩邊不會互等。仲介成交的不動產說明書不同：先看文件的狀態，還是草稿才鎖案件。

附件二完成時，資料庫在包租業者的組織登錄「轉租同意」的出租權源（ADR-0112 決議 5，`documents_register_sublease_consent`）：包租案件的每個標的一筆，已驗證，登錄時間是附件二的完成時間，不要求上傳。業者在這個單位已有有效的主要權源時登錄成非主要的。包租案件離開生效中或被放棄時，這幾筆在同一個交易失效。附件二在包租案件結束或放棄之後才完成時，不登錄。

包租案件從退租中取消退租、回到生效中時，替同一份附件二另外登錄一筆（`cases_restore_sublease_consent`，migration 0510，#1455）：

- 登錄時間是取消退租的時間。原本那一筆維持已失效，不改寫，所以查得出中間發生過退租與取消。
- 只恢復因為包租案件離開生效中而失效的（`case_ended`）。使用者停用、上游失效、移交、合併的不恢復。
- 主要與否照第一次登錄的規則。發起與取消得重複，同一時間最多一筆有效。
- 刊登不自動重新上架，由業者自己重新發布。
- 0510 之前已經取消過退租、目前生效中的包租案件，由 migration 0511 補登，登錄時間是最後一次取消退租的時間。

轉租送簽讀這張表（`org.sublease_consent_in_force`）：前提的包租案件有效、而且有有效的轉租同意才放行，沒有時原因是 `no_sublease_consent`。

#### 出租權源的規則

| 題目 | 規則 |
| -- | -- |
| 主要出租權源 | 同一租賃單位、同一出租人組織，有效的一筆。唯一鍵含組織：代管與包租時屋主與業者的權源同時有效（ADR-0013 決議 10、ADR-0026 決議 3 的 2026-12-18 修訂） |
| 新增 | 使用者新增的一律是待驗證。轉租同意只由系統依已完成的附件二登錄（附件二完成時、包租案件取消退租時），不得手動新增。一份附件二在一個租賃單位，同一時間最多一筆有效 |
| 修改 | 只能從有效改成失效，失效要記時間與原因。已失效的不得再改，不得刪除 |

#### 仲介成交的租賃案件

| 步驟 | 誰做 | 在哪裡 |
| -- | -- | -- |
| 帶入居間 | 平台。租賃單位有生效的委託租賃案件時，建立租賃案件就寫 `brokered_under` | 建立案件 |
| 指派經紀人、上傳說明書 | 經紀業者 | 自己的委託租賃案件頁 |
| 送簽說明書 | 擬約的主辦組織。承租人的姓名與 Email 在租約草稿裡，經紀業者看不到 | 租賃案件頁 |
| 簽署說明書 | 依序：經紀人、出租人、承租人 | 簽署服務商 |
| 送簽租賃契約書 | 擬約的主辦組織。說明書完成之前擋下 | 合約頁 |

不動產說明書送簽之後，租約草稿不能換出租人與承租人，否則換來的人沒有簽過。簽完之後要換人，得放棄案件重新擬約。文件在簽時，也不能刪除租約草稿。

不動產說明書送簽處理中，不得換檔案（0523、#1641），規則與契約相同（2.2 節）。資料庫回 `CS002`，上傳的 API 回 409 `disclosure_sending`，超過 10 分鐘沒有結果時不再擋。送簽在建立任務之前與寫回結果之前，各鎖住說明書，比對一次讀到的檔案和登記的檔案（SHA-256）。不同時送簽不成立，API 回 409 `disclosure_changed`；任務已建立時向服務商撤回。契約與說明書用同一個函式判斷送簽處理中（`org.subject_sending`）。

同一段期間也不得換簽署人、放棄案件或刪除租約草稿（0526、#1654），錯誤代碼、說明與 10 分鐘的時限都和換檔案相同。範圍是租約草稿的出租人與承租人姓名、Email 四個欄位，以及經紀人的席位。租金等其他欄位照常能改。送簽的兩次比對也重讀簽署人（`src/lib/case-documents/property-disclosure.ts`）：當事人或經紀人不同、案件已放棄、租約草稿不在，送簽都不成立，`disclosure_changed` 的說明寫是哪一種。

經紀人的席位在不動產說明書簽署中也不得換，同樣回 `CS002`：改派和送簽同時進行時，改派可能等到送簽成立之後才寫入。

送簽與修改的鎖順序是合約、案件、文件。例外是簽署結果與撤回：先鎖文件，再寫案件。它們不鎖合約，所以送簽鎖住合約之後先看文件的狀態，已離開草稿就不再鎖案件，兩邊不會互等。附件二的做法不同，先鎖案件再看狀態，見本節的「包租案件」。

使用者不能自己勾居間。經紀業者必須先有委託契約書，才能刊登與仲介（經紀業條例第 21 條第 1 項），沒有委託租賃案件就不算居間。平台在上傳的說明書最後加一頁簽署欄，不改原檔的內容。跨組織的讀寫走 `0312_brokering.sql` 的定義者函式：主辦組織只讀得到被指派的那一位經紀人，讀不到人員名單。

#### 放棄簽署中的案件

| 情況 | 能不能放棄 |
| -- | -- |
| 合約、不動產說明書或附件二送簽處理中 | 稍後再試。超過 10 分鐘沒有結果時能放棄 |
| 還有文件在簽，包括不是案件目前那一份的合約或附件二 | 先撤回 |
| 沒有文件在簽，契約書沒有完成 | 能 |
| 契約書已完成，另一份必要文件被拒簽或撤回 | 能。要確認雙方已同意終止契約，並填原因 |
| 案件停在草稿，但有一份契約書已完成（#1276 之前送出的不是目前的那一份） | 和上一列相同 |

法律沒有明文規定平台要怎麼處理。契約因雙方意思表示一致而成立（民法第 153 條第 1 項），平台的操作不能讓它失效，所以放棄案件不終止契約，畫面寫明這一點。已完成的文件不刪除也不改狀態（ADR-0006）。原因記在案件事件，不寫進稽核紀錄。

#### 日期

寫入函式的時間參數是選填。route 不傳，由資料庫在寫入當下取；種子傳回溯的時間。時間不得來自請求內容。

#### 時間的規則（#856，ADR-0115）

網站的請求不得寫入過去或未來的時間，只有示範資料的種子能寫回溯的時間。規則、理由與沒有納入的部分在 [ADR-0115](adr/0115-backdated-times-only-for-the-demo-seeder-role-enforced-by-the-database-and-recorded-in-the-audit-chain.md)，這裡只列操作的要點。

| 項目 | 規則 |
| -- | -- |
| 種子的身分 | 資料庫登入身分（`session_user`）是 `demo_seeder`。這個角色不在 migration 建立，由示範站與本機開發的建置步驟建立（`node scripts/db/create-demo-seeder.mjs`，內容在 `db/demo-seeder.sql`），測試的 `createTestDb` 也會建。正式環境不建。 |
| 網站的身分 | 每個收時間或日期參數的資料庫函式呼叫 `control.clock_ok`、`control.require_clock_w` 或 `control.require_today`：與資料庫時間相差超過 300 秒（日期是資料庫的今天）時丟 `22023`，過去與未來都擋。 |
| 直接寫表的路徑 | 合約的建立時間與送簽歷程、簽署任務的建立、刊登的發布與下架時間、案件的 `created_at` 與 `updated_at`、案件事件的 `occurred_at`、文件（`org.documents`）的 `created_at` 與 `updated_at`、營運端 `control.ops_*` 的 `created_at` 由觸發器擋；合約的契約交付日填寫時間（`review_delivered_at`）由觸發器寫 `control.clock_now()`，呼叫端的值不讀；服務商事件的時間（簽署、完成、拒簽、撤回、文件的 `completed_at`，與案件事件裡簽署服務商回報的結果）界線是不早於簽署任務、合約或文件、案件三者建立時間中最晚的前 60 秒（`org.sign_task_floor`），不晚於現在 300 秒；簽署任務的標的建立後不得改，合約有簽署任務後不得改案件；webhook 收件匣只經 `control.inbox_insert` 與 `control.inbox_transition` 寫；建案、送簽、模擬簽署與營運端員工的 lib 函式進場另外呼叫 `assertClock`（`src/lib/pg/clock.ts`），讓錯誤更早出現。 |
| 種子的連線 | 示範資料的種子（`npm run db:seed-mock`，`scripts/seed-mock.mjs`）的 `DATABASE_URL` 必須是 `demo_seeder` 的登入連線，不是 `app_rw`，也不是管理者。建立角色與密碼：`ADMIN_DATABASE_URL=... DEMO_SEEDER_PASSWORD=... node scripts/db/create-demo-seeder.mjs`（先執行 `npm run db:migrate`）。用 `app_rw` 連線時，帶入過去時間的寫入被資料庫擋下（`22023`）。`demo_seeder` 的權限不得大於 `app_rw`：migration 裡用 `current_user` 判斷「應用程式的寫入」的觸發器一律寫 `current_user IN ('app_rw', 'demo_seeder')`（`src/lib/pg/seeder-parity.test.ts`）。 |
| 稽核 | 種子每一筆帶入時間的寫入，在稽核鏈記 `demo_seed.write`：種類、帶入的時間與實際寫入的時間。 |
| 沒有時間參數的判定 | 讀取當下才判定的規則（申請接受 30 天後失效）用 `control.clock_now()`。種子在交易內呼叫 `setSeedClock(tx, at)`，其他身分永遠讀到資料庫時間。 |
| 新增函式 | 參數型別是 `date`、`timestamp`、`timestamptz` 而且 `app_rw` 能執行的函式必須呼叫時間檢查（例外要在測試的白名單寫理由），會寫入的函式還要呼叫 `require_clock_w` 或 `note_demo_write`。`src/lib/pg/clock-window.test.ts` 用系統目錄逐一檢查。 |
| 測試 | 暫時換成種子身分：`asSeed(db, fn)`（`src/lib/pg/test-harness.ts`）。正式環境沒有這個角色：`src/lib/pg/demo-seeder-absent.test.ts`。 |
| 簽署時間 | 簽署模組的 `send` 與 `simulateEvent` 收選項 `at`。route 不傳 `at`，由資料庫在寫入當下取，不讀請求內容：`contracts.send-time.route.test.ts` 確認請求帶 `at`、`now`、`occurred_at` 都不影響時間。 |

這一輪補上的漏洞：`registry.create_mandate_request`、`submit_mandate_request`、`withdraw_mandate_request`、`confirm_mandate_request_draft`、`attach_mandate_request_transcript` 與六個讀取函式原本沒有檢查。`decline_mandate_request`、`end_mandate_request`、`accept_mandate_request` 與 `expire_mandate_requests` 原本只擋未來，過去的時間讓已失效的申請復活。`registry.create_titleholder`（0325）、`org.assign_broker`、`org.submit_property_disclosure`、`registry.unlist_expired_master_lease` 也沒有檢查。

#### 寫入函式（lib，時間由呼叫端注入）

| 事 | 函式 | route |
| -- | -- | -- |
| 合約送簽 | `sendContractForSigning`（`src/lib/contracts/send.ts`） | `POST /api/contracts/[id]/send` |
| 模擬簽署事件 | `signing.simulateEvent(subject, event, reason, { at })` | `POST /api/mock/advance` |
| 建立租賃、包租、轉租案件與草稿 | `createCaseDraftFromProperty`（`src/lib/contracts/create-draft.ts`） | `POST /api/contracts` |
| 建立委託管理案件與草稿 | `createManagementCaseDraft` | 同上，`case_kind: 'management'` |
| 建立委託租賃案件與草稿 | `createLettingMandateCaseDraft` | 同上，`case_kind: 'letting_mandate'` |
| 業者代傳謄本 | `attachTranscriptFlow`（`src/lib/mandate-requests/practice-files.ts`，原本就有） | `POST /api/mandate-requests/[id]/transcript` |
| 前台詢問 | `submitInquiry(listingId, input, now)` | `POST /api/rent/listings/[id]/inquiries` |
| 營運端部門、角色、員工 | `ensureOpsDepartment`、`ensureOpsRole`、`addOpsStaff`（`src/lib/ops-rbac/store.ts`） | 沒有 route，只給種子用 |

## 5. 每個畫面用哪個函式

入口是 `import { caseModel } from '@/lib/case-model'`。函式不讀時鐘，需要「現在」時由呼叫端傳入 `now`。

| 畫面 | 要顯示的事 | 函式 | 狀態 |
| -- | -- | -- | -- |
| 案件頁、案件列表 | 六步中的位置 | `deriveSpineStep(facts)` | 已實作 |
| 案件頁、我的待辦 | 簽約清單與每項的下一步 | `deriveDocumentItems(facts, now)` | 已實作 |
| 案件頁、案件列表 | 被哪一件前提擋住 | `deriveBlockers(facts)` | 已實作 |
| 簽署事件進來時 | 案件是草稿還是簽署中 | `deriveContractingState(facts)` | 已實作 |
| 簽署事件進來時 | 必要項目都完成了沒，能不能生效 | `checkActivation(facts)` | 已實作 |
| 屋主的租賃單位頁 | 委託與出租兩段清單、出租方式、轉租資料 | `deriveOwnerUnitView(input, now)` | 已實作 |
| 刊登的入口與送出 | 能不能刊登、要不要指定經紀人 | `deriveListingEligibility(facts, now)` | 已實作 |
| 轉租案件頁、我的待辦 | 通知出租人的期限與方式 | `deriveSubleaseNotice(facts, now)` | 已實作 |
| 建立案件 | 標的對不對、要哪些條件與文件 | `checkTargets(kind, targets)`、`requirementsOf(kind, conditions)` | 已實作 |
| 寫入狀態前 | 這個轉移允不允許 | `canTransition(kind, from, to)`、`statesOf(kind)` | 已實作 |
| 我的待辦 | 等誰、做什麼、到期日 | 由項目狀態、簽署進度與承辦人推導 | 第二步。草稿案件、申請與詢問已由 `loadMyTodo`（`src/lib/my-todo/load.ts`，#910）讀出；簽署中、進行中與已結案的待辦等示範資料第二批寫入後再接 |
| 資產總覽 | 資產健康度 | 指標另定 | 第二步 |
| 案件的文件狀態 | 從資料庫讀出輸入 | `loadCaseSnapshot`（`src/lib/case-store/dispatch.ts`） | 已實作 |
| 刊登 | 從資料庫讀出輸入 | `loadListingEligibility`（`src/lib/listings/eligibility.ts`） | 已實作 |
| 六步骨幹、簽約清單、我的待辦 | 從資料庫讀出完整的 `CaseFacts` | 讀取程式 | 第二步，和畫面一起做。案件列表已做：`loadCaseListRows`（`src/lib/case-list/db-rows.ts`，#911）。共有人同意有沒有完成與別組織主辦的案件的前提是否生效由 `loadCoOwnerConsentMet`、`loadPrerequisites`（`src/lib/case-store/gate-facts.ts`，#484）讀出，只有布林。案件詳情（`src/lib/case-detail/load.ts`）還沒接，由 #1052 做 |

## 6. 新增一種業務

1. 在 `src/lib/case-model/definitions/` 加一個定義檔。
2. 在 `definitions/index.ts` 加一行。
3. 在資料庫的 `case_kind` 與 `(case_kind, state)` 限制加上新值，值取自 `statesOf(kind)`。

推導函式不用改。`extensibility.test.ts` 用一種只在測試裡的業務證明這一點。新業務用到新的文件種類、前提種類、成立條件或寫回種類時，另在 `types.ts` 加值。
