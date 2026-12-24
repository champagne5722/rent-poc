# 盤點 B 組（15 頁）：刪頁前會消失的規則、沒有 API 的動作、一起失效的連結

票號 #1142，類別：契約。查的位置：repo 根目錄。
路徑都相對於這個資料夾。沒有改任何檔。

## 結論

1. 15 頁的 `page.tsx` 都很薄：只呼叫 `src/lib/**` 的載入函式，再選元件。`page.tsx` 與元件內沒有 `withTx(`、`inOrgTx(`、`.query(`、`@/lib/pg` 的資料庫匯入，也沒有 `'use server'`。所以「要搬的讀取邏輯」是 0 處。載入函式全在 `src/lib`，刪頁後還在。
2. 大部分規則在 `src/lib` 與資料庫函式，伺服器也有。找到 4 條「只有畫面有」（F1 到 F4），9 處「畫面自己算、規則層沒有對應函式」（G1 到 G9）。
3. 每個使用者動作都有 API。其中 3 個動作是畫面串兩次 API，沒有單一 API（A1 到 A3）。
4. 有 6 組資料只有載入函式、沒有對應的 GET API（L1 到 L6）。新畫面若用 API 串接，這些資料取不到。
5. 刪頁會連動：選單、通知信連結、通知資料庫函式、登記檔、E2E、操作手冊、單元測試都有引用（第 4 節）。
6. 注意：`/desk` 與 `/desk/co-owner-consents/[id]` 在 `src/lib/ui-structure/route-registry.mjs:38-39` 標 `status: 'migrated'`，已用 `src/components/reui/templates` 的版型，不是 Ant Design。是否要刪由主控決定。

## 1. 摘要表

「保留程式連結」算 `src/`（非測試、非 B 組頁面與元件）加 `db/migrations` 的連結行數，含兩個登記檔。E2E、scripts、手冊、測試另列在第 4 節。

| 頁 | 只有畫面有的規則 | 畫面自己算 | 沒有單一 API 的動作 | 要搬的讀取邏輯 | 保留程式連結 |
| -- | -- | -- | -- | -- | -- |
| requests/(list) | 0 | 2（G1、G4） | 0 | 0 | 8 |
| requests/[id]/(detail) | 0 | 2（G2、G3） | 0 | 0 | 14 |
| requests/new | 0 | 0 | 1（A1） | 0 | 2 |
| requests/proxy/[id] | 1（F4） | 1（G1） | 0 | 0 | 2 |
| requests/proxy/new | 0 | 1（G1） | 1（A2） | 0 | 2 |
| inquiries/(list) | 0 | 0 | 0 | 0 | 3 |
| inquiries/[id]/(detail) | 1（F1） | 0 | 0 | 0 | 3 |
| desk/(list) | 0 | 1（G8） | 0 | 0 | 5 |
| desk/items/[id] | 1（F2） | 1（G7） | 0 | 0 | 3 |
| desk/ownership/[id] | 1（F3） | 1（G5） | 0 | 0 | 3 |
| desk/co-owner-consents/[id] | 0 | 1（G6） | 0 | 0 | 5 |
| practice/(page) | 0 | 0 | 0 | 0 | 5 |
| practitioner/(page) | 0 | 1（G9） | 0 | 0 | 4 |
| payment-accounts/(list) | 0 | 0 | 1（A3） | 0 | 3 |
| settings/members/(list) | 0 | 0 | 0 | 0 | 3 |
| 合計 | 4 | 11（G1 算三頁） | 3 | 0 | 65 |

## 2. 要修的清單

### 2.1 只有畫面有的規則（伺服器不檢查）

**F1 詢問的狀態轉換只有畫面限制**（頁：inquiries/[id]）
- 規則：已結束的詢問不再有任何動作；聯絡資料已刪除的詢問不能改狀態；「標記已聯絡」只在狀態是「新」時出現。
- 畫面：`src/lib/inquiries/display.ts:114-119`（closed 與 purged 回空動作）、`:120`（fresh）、`:135`（`contacted: canManage && fresh`）。畫面元件 `src/components/InquiryDetail.tsx:72-96` 用它。規則函式在 `src/lib`，刪頁後還在，但 API 沒有呼叫它。
- API：`src/app/api/inquiries/[id]/route.ts:24-37`（PATCH）。
- 我怎麼確認伺服器沒有：PATCH 只擋 `inquiry.status === 'drafted'`（`route.ts:33`），資料庫更新的條件只有 `status <> 'drafted'`（`src/lib/inquiries/repository.ts:58-60`）。已結束的詢問仍能被改成已聯絡或已結束，聯絡資料已刪除的詢問也能改。`src/lib/inquiries/viewing.ts:51,63`（看屋）有擋，狀態 PATCH 沒有。

**F2 證書、任職、同意書核對的「核對管道」限制只有畫面有**（頁：desk/items/[id]）
- 規則：證書與任職核對只能選「resim（人工查詢）」；同意書核對只能選「文件核對」。
- 畫面：`src/components/CredentialReviewPanel.tsx:36-40`（`CHANNEL_OPTIONS` 依類型只給一個）、`:241`。
- API：`src/app/api/desk/items/[id]/credential-check/route.ts`，流程 `src/lib/practitioners/flows.ts:252`。
- 我怎麼確認：`src/lib/practitioners/rules.ts:155` 與 `src/lib/practice-entities/rules.ts:124` 只檢查「在三個管道內」（`MANUAL_CHANNELS`，`practice-entities/rules.ts:87`）。資料庫函式 `db/migrations/0025_practitioners.sql:279` 也只檢查三個管道。沒有依項目類型限制。

**F3 已決定的衝突個案仍能新增聯絡紀錄**（頁：desk/ownership/[id]）
- 規則：個案已決定後，不能再記聯絡。
- 畫面：`src/components/ownership/conflict/ConflictCase.tsx:50`（只在 `open` 時畫表單）。
- API：`src/app/api/desk/ownership/[id]/contacts/route.ts:16-42`。
- 我怎麼確認：`src/lib/ownership/conflict.ts:60-66` 只驗表單格式。資料庫函式 `registry.record_ownership_contact`（`db/migrations/0075_ownership_conflicts.sql:196-236`）只查個案存在與時間界線（`:217-226`），沒有查個案是否已決定。

**F4 代辦申請：沒有謄本時不能重發與作廢連結，只有畫面有**（頁：requests/proxy/[id]）
- 規則：申請還沒代傳謄本時，不給「重發」與「作廢」；已作廢時不再給「作廢」。
- 畫面：`src/components/proxy-requests/proxy-request-view.ts:57-68`（`reissue: open && has_transcript`、`revoke: open && has_transcript && !link_revoked`）。
- API：`src/app/api/proxy-requests/[id]/link/route.ts:18-48`。
- 我怎麼確認：資料庫函式 `registry.reissue_proxy_link` 只查狀態、屋主已確認、代填資料存在、是否過期（`db/migrations/0090_proxy_requests.sql:326-330`），沒有查謄本。`registry.revoke_proxy_link`（`:275-283`）也沒有。影響低：`src/app/api/proxy-requests/route.ts:40` 的說明寫「沒有謄本的連結視為無效」。

### 2.2 畫面自己算，規則層沒有對應函式

| 編號 | 檔與行號 | 內容 | `src/lib` 有沒有對應 |
| -- | -- | -- | -- |
| G1 | `src/components/proxy-requests/proxy-request-view.ts:24-97`（`proxyDisplay`、`proxyTag`、`proxyLinkIsOpen`、`proxyActions`、`proxyNextStep`、`proxyDetailHref`） | 代辦申請的階段與狀態決定「能做哪些動作」「下一步寫什麼」「查看連到哪裡」 | 沒有。`src/lib/proxy-requests/stage.ts:10-22` 只有階段名稱與文字。這個檔只被 B 組元件匯入（`RequestList.tsx`、`ProxyRequestDetail.tsx`、`ProxyStageTag.tsx`、`proxy-request-api.ts`），刪頁後消失 |
| G2 | `src/components/mandate-requests/OwnerRequestFlow.tsx:226-232`、`:378-392`、`:512-518` | 屋主端：依 `request.status` 與步驟決定顯示轉錄區、過期畫面、步驟條、「送出申請」是否停用（`submitDisabled = 沒選單位 \|\| (顯示告知且未同意)`） | 部分。`src/lib/mandate-requests/owner-steps.ts` 有 `canPickUnit`、`submitBlockedText`；`principal-notice.ts` 有 `noticeAllowsSubmit`。「合起來能不能送出」的組合在元件。伺服器 `submit/route.ts:45-80` 有全部檢查 |
| G3 | `src/components/mandate-requests/PracticeRequestDetail.tsx:139`、`:156-158`、`:253-286`、`:343` | 業者端：「重新產生連結」只在 `status === 'pending_owner'`（`:253`）；哪個角色看到哪些按鈕；期限標題依狀態切換 | 部分。`view.ts:208`（`practiceCanRespond`）、`:213`（`canEndRequest`）、`practice-detail.ts`（`draftState` 等）有。「能不能重新產生連結」只在元件（`:253`）。伺服器 `link/route.ts:27-29` 有 not_open |
| G4 | `src/components/mandate-requests/RequestList.tsx:83`、`:103` | 列表：已送出的委託管理代辦申請多顯示「補填」連結（`proxy.stage === 'submitted' && proxy.kind === 'management'`） | 沒有 |
| G5 | `src/components/OwnershipReviewPanel.tsx:79-119`、`:196`、`:398`、`:530-533` | 審核台：狀態到「下一步」文字（`nextStepFor`、`rekeyNextStep`）；`willVerify = 兩項都相符` 後顯示「送出後物件對外狀態」；哪些狀態顯示判定表單 | 部分。`rekey-display.ts` 有 `REKEY_NEXT_STEP`，`review-status.ts` 有 `ownershipItemStatus`。組合在元件。「送出後狀態」畫面自己預測，實際結果可能是 held 或所有權變更（`decision/route.ts:31`），預覽來自 `preview` route |
| G6 | `src/components/CoOwnerConsentReviewPanel.tsx:68-74`、`:164-170`、`:292-340` | 共有人同意書審核：狀態到「下一步」文字（`STEPS`）、`forRequest`（目標是申請還是合約）、哪個狀態顯示判定表單或撤回表單 | 部分。`desk-view.ts:27`（`consentStatusOf`）有。文案表與表單可用性在元件。伺服器有（見附錄 15） |
| G7 | `src/components/CredentialReviewPanel.tsx:77`、`:115-122` | 任職核對：同證號在別處有「已驗證」任職且是租賃住宅管理人員時，提示「不能判定相符」，否則提示「請依 resim 判定」 | 沒有函式。專任規則在資料庫索引（`flows.ts:280-281`，route `credential-check/route.ts:28-31` 回 422），畫面只是提早提示 |
| G8 | `src/components/DeskQueue.tsx:35-45` | 佇列：出租權源項目等待時間只算工作日、其他算日曆日；超過 3 日加「（超過 3 日）」 | 部分。`display.ts:79`（`isBacklogged`）、`review-status.ts` 有。選擇哪一種算法與文字在元件 |
| G9 | `src/components/PractitionerPanel.tsx:194`、`:222-227` | 我的證書：`agreed`（告知已同意且是目前版本）決定顯示表單；`canJustEmploy`（已驗證證書且沒有未失效任職）決定顯示「建立任職」鈕 | 沒有函式。伺服器：證書 route 回 409 `consent_required`（`practitioner/certificates/route.ts:58-59`）；任職專任由資料庫（`flows.ts:281`） |

### 2.3 沒有單一 API 的動作（畫面串兩次呼叫）

| 編號 | 位置 | 做法 |
| -- | -- | -- |
| A1 | `src/components/mandate-requests/RequestNewPage.tsx:152-198` | 先 `POST /api/mandate-requests`，再 `POST /api/mandate-requests/{id}/transcript`。第二步失敗時申請已存在，畫面只顯示警告（`:179-191`） |
| A2 | `src/components/proxy-requests/ProxyRequestNewPage.tsx:129-168` | 先 `POST /api/proxy-requests`，再 `POST /api/mandate-requests/{id}/transcript`。「謄本傳完才給連結」只在畫面（`:153-164`） |
| A3 | `src/components/PaymentAccountList.tsx:307-326` | 「停用並新增」：先 `POST /api/payment-accounts/{id}/deactivate`，成功才開新增表單再 `POST /api/payment-accounts`。兩步不是同一個交易 |

### 2.4 只有載入函式、沒有對應 GET API 的資料（載入函式保留）

| 編號 | 頁 | 資料 | 載入函式 | 現有 API 為什麼不夠 |
| -- | -- | -- | -- | -- |
| L1 | requests/[id]（業者） | `unitMarks`、`principal`、`cases`、`managerName`、`managerCertificateNo`、`canDraft`、`canReissueLink`、`isAdmin` | `src/lib/mandate-requests/page-load.ts:215-233`、`practice-detail-data.ts:19-43` | `GET /api/mandate-requests/[id]` 只回申請本身（`route.ts:19-30`）。搜尋結果顯示 `loadRequestPrincipal` 等函式只被 `page-load.ts` 使用 |
| L2 | requests/[id]（屋主） | `caseId`、`consentUnits`、`contractSent`、`canEnd` | `page-load.ts:182-203`、`owner-repository.ts:143,161` | 同上 |
| L3 | requests/(list)、requests/new、requests/proxy/new | `creatableKinds`、`canCreate` | `page-load.ts:51-99`、`src/lib/proxy-requests/page-load.ts:19-34` | 沒有 API 直接回。可由 `GET /api/practice/registration` 加 `requestKindsFor`（`src/lib/mandate-requests/view.ts:35`）算出 |
| L4 | inquiries/[id] | `canManage` | `src/lib/inquiries/page-load.ts:47-49` | `GET /api/inquiries/[id]` 只回詢問（`route.ts:13-21`） |
| L5 | desk/co-owner-consents/[id] | `today`（臺北時間日期，限制撤回日期欄） | `co-owner-desk-load.ts:27`；`taipeiToday` 在 `co-owner-desk.ts:234` | `GET /api/desk/co-owner-consents/[id]` 回 `{header, preview}`（`route.ts:25`），沒有 today |
| L6 | desk/items/[id] | 依項目類型分派到哪個畫面（ownership、co_owner_consent、credential、review、已退場）與 `nowIso` | `src/lib/practice-entities/desk-load.ts:50-72` | 四個 GET route 存在（`/api/desk/items/[id]`、`/credentials/[id]`、`/ownership/[id]`、`/co-owner-consents/[id]`），內容我沒讀，分派規則只在載入函式 |

另外，這些載入函式直接用資料庫交易，都在 `src/lib`，刪頁後還在：`mandate-requests/page-load.ts:57,88,165,272`、`proxy-requests/page-load.ts:23,45`、`inquiries/page-load.ts:20,42`、`practice-entities/desk-load.ts:36`、`practice-entities/page-load.ts:30`、`practitioners/page-load.ts:20`、`payment-accounts/load.ts:20`、`orgs/members-load.ts:20`。`ownership/desk-load.ts` 與 `co-owner-desk-load.ts` 經 `operatorRuns`（`src/lib/ownership/operator.ts`），未逐行讀。

## 3. 每頁的動作與 API 對照

`{}` 是路徑參數。「連結」表示只導覽，不呼叫 API。

### requests/(list)
| 動作 | API 或連結 |
| -- | -- |
| 查看 | 連結 `/requests/{id}`（`RequestList.tsx:27`） |
| 產生申請連結 | 連結 `/requests/new`（`:51`） |
| 建立代辦申請 | 連結 `/requests/proxy/new`（`proxy-request-view.ts:97`） |
| 查看代辦、補填 | 連結 `proxyDetailHref`（`:94`） |
| 讀資料 | 載入函式 `loadRequestList`（`page-load.ts:51`）。同資料 API：`GET /api/mandate-requests`、`GET /api/proxy-requests` |

### requests/[id]/(detail)
| 動作 | API |
| -- | -- |
| 屋主確認代填資料 | `POST /api/mandate-requests/{id}/confirm-draft`（`OwnerRequestFlow.tsx:250`） |
| 屋主送出申請 | `POST /api/mandate-requests/{id}/submit`（`:284`） |
| 屋主收回 | `POST /api/mandate-requests/{id}/withdraw`（`:320`） |
| 屋主或業者結束 | `POST /api/mandate-requests/{id}/end`（`:350`、`PracticeRequestDetail.tsx:164`） |
| 讀、記告知 | `GET`、`POST /api/mandate-requests/{id}/principal-notice`（`PrincipalNoticeBlock.tsx:76,118`） |
| 讀租賃單位選單 | `GET /api/mandate-requests/unit-options`（`OwnerRequestFlow.tsx:99`） |
| 重讀申請 | `GET /api/mandate-requests/{id}`（`:235`） |
| 讀謄本狀態 | `GET /api/properties/{id}/ownership`（`OwnerTranscriptStep.tsx:21`） |
| 同意謄本告知 | `POST /api/properties/{id}/ownership/consent`（`OwnershipPanel.tsx:189`） |
| 上傳謄本 | `POST /api/properties/{id}/ownership`（`:257`） |
| 業者接受 | `POST /api/mandate-requests/{id}/accept`，body `manager_employment_id`（`PracticeRequestDetail.tsx:164,187`） |
| 業者不接受 | `POST /api/mandate-requests/{id}/decline`（`:164`） |
| 重新產生連結 | `POST /api/mandate-requests/{id}/link`（`:214`） |
| 擬定合約 | `POST /api/contracts`，經 `submitNewCase`（`DraftContractEntry.tsx:41`，`src/lib/case-create/submit.ts`） |
| 共有人同意書：讀、上傳、告知、撤下 | `GET`、`POST /api/mandate-requests/{rid}/units/{uid}/co-owner-consents`、`.../notice`、`.../{cid}/withdraw`（`CoOwnerConsentPanel.tsx:128,232,309`） |
| 共有人同意書：讀所有權部 | `GET /api/properties/{pid}/ownership-roster`（`:193`） |
| 候選管理人員 | 只有載入函式。`GET /api/mandate-requests/manager-candidates` 存在但頁面不呼叫 |
| 複製連結 | 瀏覽器剪貼簿（`src/lib/request-link/copy-request-link.ts`），無 API |
| 前往案件、執業主體 | 連結 `/cases/{id}`、`/practice` |

### requests/new
| 動作 | API |
| -- | -- |
| 產生申請連結 | `POST /api/mandate-requests`（`RequestNewPage.tsx:167`） |
| 代傳謄本 | `POST /api/mandate-requests/{id}/transcript`（`:185`） |
| 複製連結 | 剪貼簿，無 API |

### requests/proxy/[id]
| 動作 | API |
| -- | -- |
| 傳謄本 | `POST /api/mandate-requests/{id}/transcript`（`proxy-request-api.ts:57`） |
| 重發確認連結 | `POST /api/proxy-requests/{id}/link`（`:65`） |
| 作廢連結 | `DELETE /api/proxy-requests/{id}/link`（`:69`） |
| 請屋主補填 | `POST /api/proxy-requests/{id}/contact-link`（`:74`） |
| 重新建立、前往申請 | 連結 `/requests/proxy/new`、`/requests/{id}` |

### requests/proxy/new
| 動作 | API |
| -- | -- |
| 建立代辦申請 | `POST /api/proxy-requests`（`proxy-request-api.ts:49`） |
| 代傳謄本 | `POST /api/mandate-requests/{id}/transcript`（`:57`） |

### inquiries/(list)
| 動作 | API |
| -- | -- |
| 篩選狀態 | 畫面內篩選（`InquiryList.tsx:45-47`），無 API |
| 查看、前往物件 | 連結 `/inquiries/{id}`、`/properties`、`/properties/{id}` |
| 讀資料 | 載入函式 `loadInquiryList`。同資料 API：`GET /api/inquiries`（route 存在，內容未讀） |

### inquiries/[id]/(detail)
| 動作 | API |
| -- | -- |
| 用這筆詢問擬約 | `POST /api/contracts`，body `{property_id, case_kind:'lease', inquiry_id}`（`src/lib/inquiries/display.ts:147-151`） |
| 標記已聯絡、已結束 | `PATCH /api/inquiries/{id}`（`display.ts:153-154`） |
| 記下、改期看屋 | `PUT /api/inquiries/{id}/viewing`（`:158`） |
| 取消看屋 | `DELETE /api/inquiries/{id}/viewing`（`:161`） |

### desk/(list)
只有連結：每列連到 `reviewHref`（`src/lib/practice-entities/display.ts:44-47`）。切換「待核對／已結案」是畫面內切換。資料 `loadDeskQueue`，同資料 API `GET /api/desk/queue`。

### desk/items/[id]
| 動作 | API |
| -- | -- |
| 登錄業別核對 | `POST /api/desk/items/{id}/check`（`DeskItemPanel.tsx:257`） |
| 判定統編歸屬 | `POST /api/desk/items/{id}/claim`（`:346`） |
| 登錄證書、任職、同意書核對 | `POST /api/desk/items/{id}/credential-check`（`CredentialReviewPanel.tsx:84`） |
| 開啟證據檔 | 連結 `GET /api/desk/evidence/{id}`（`EvidenceCard.tsx:31`） |

### desk/ownership/[id]
| 動作 | API |
| -- | -- |
| 判定前預覽、送出判定 | `POST /api/desk/ownership/{id}/preview`、`POST .../decision`（route 存在；呼叫在 `src/lib/ownership/decision-flow.ts`，未讀全文） |
| 開啟謄本原檔 | 連結 `GET /api/desk/ownership/{id}/file`（`OwnershipReviewPanel.tsx:153`） |
| 修正建號核准、駁回 | `POST /api/desk/ownership/{id}/rekey-decision`（呼叫在 `rekey-flow.ts`，未讀全文） |
| 衝突：預覽、決定 | `POST .../conflict-preview`、`POST .../conflict-decision`（`ConflictDecision.tsx:195,249`，經 `conflict-api.ts`） |
| 衝突：記聯絡 | `POST .../contacts`（`ConflictContactForm.tsx:124`） |
| 衝突：先前一方原檔 | 連結 `GET /api/desk/ownership/{id}/conflict/file`（`ConflictSides.tsx:74`） |

### desk/co-owner-consents/[id]
| 動作 | API |
| -- | -- |
| 通過或退回 | `POST /api/desk/co-owner-consents/{id}/decision`（`src/lib/co-owner-consent/desk-view.ts:249`） |
| 記錄撤回同意 | `POST /api/desk/co-owner-consents/{id}/end`（`:278`） |
| 開啟原檔 | 連結 `GET /api/desk/co-owner-consents/{id}/file`（`preview.fileUrl`，`CoOwnerConsentReviewPanel.tsx:270`） |
| 讀詳情 | `GET /api/desk/co-owner-consents/{id}`（存在，頁面改用載入函式） |

**這頁的逐項確認（任務書指定）**
- 動作只有 3 個：通過或退回、記錄撤回同意、開啟原檔。3 個都有 API，見上表。
- 判定規則不在畫面。畫面的 `validateReviewForm`（`desk-view.ts:159-178`）與 `validateEndFormValues`（`:181-191`）在 `src/lib`，只是提早提示；伺服器重做一遍：
  - 通過時必須全部勾選、範本版本、期間、備註不含身分證字號：資料庫函式 `registry.decide_co_owner_consent`（`db/migrations/0100_co_owner_consents.sql:1309-1335`）。表單格式：`src/lib/co-owner-consent/review.ts:110-203`。
  - 重新核對（合約仍是草稿、簽約組織是已核對所有權人、涵蓋列對得到最新所有權部）：同函式 `:1337-1342`。
  - 已判定不能再判定：`:1288-1291`，route 回 409（`decision/route.ts:45-46`）。
  - 退回只收固定原因碼：`:1260-1269`。
  - 只有已通過的能記錄撤回、不能重複記錄、日期不得晚於今天：`end/route.ts:32-35`、`review.ts:202`、`co-owner-desk.ts:244`。
  - 只有營運者能呼叫：3 個 route 都經 `requireOwnershipOperator`。
- 沒有只在畫面的規則。只有顯示文字與可用性在元件：`STEPS` 文案（`CoOwnerConsentReviewPanel.tsx:68-74`）與依狀態顯示哪個表單（`:292-340`，見 G6）。這些不影響伺服器是否擋下。
- 唯一缺的是 `today`（L5）。

### practice/(page)
| 動作 | API |
| -- | -- |
| 送件或補件（業別、字號、證明文件） | `POST /api/practice/licenses`（`PracticePanel.tsx:63`） |
| 結束任職 | `POST /api/practitioner/employments/{id}/end`（`EmploymentList.tsx:33`） |
| 讀資料 | `loadPracticePage`。同資料 API：`GET /api/practice/registration`（含 `canSubmit`，`route.ts:13`）加 `GET /api/practitioner/me`（含 `orgEmployments`、`isAdmin`，`me.ts:12-21`） |

### practitioner/(page)
| 動作 | API |
| -- | -- |
| 同意或不同意個資告知 | `POST /api/practitioner/consent`（`PractitionerPanel.tsx:83`） |
| 登錄或補件證書 | `POST /api/practitioner/certificates`（`:124`） |
| 建立任職 | `POST /api/practitioner/employments`（`:144`） |
| 上傳所屬業者同意書 | `POST /api/practitioner/employments/{id}/consent-letter`（`:165`） |
| 結束任職 | `POST /api/practitioner/employments/{id}/end`（`:177`） |
| 讀資料 | `GET /api/practitioner/me` |

### payment-accounts/(list)
| 動作 | API |
| -- | -- |
| 讀持有人選單 | `GET /api/payment-accounts/holder-options`（`PaymentAccountList.tsx:91`） |
| 新增 | `POST /api/payment-accounts`（`:140`） |
| 編輯 | `PUT /api/payment-accounts/{id}`（`:140`） |
| 停用 | `POST /api/payment-accounts/{id}/deactivate`（`:296`） |
| 停用並新增 | 兩次呼叫，見 A3 |
| 篩選使用中或全部、排序 | 畫面內（`:286-293`） |

### settings/members/(list)
| 動作 | API |
| -- | -- |
| 邀請 | `POST /api/org/members`（`MembersPanel.tsx:82`） |
| 改角色 | `PATCH /api/org/members/{userId}`（`:147`） |
| 移除或離開 | `DELETE /api/org/members/{userId}`（`:170`）；移除自己後畫面導向 `/login`（`:173`），這段導向只在畫面，API 回 `self: true`（`members/[userId]/route.ts:47`） |
| 撤銷邀請 | `DELETE /api/org/invitations/{id}`（`:214`） |
| 讀資料 | `GET /api/org/members`（含 `me`，`route.ts:14`） |

## 4. 每頁的失效清單

行號為「寫著這個網址的位置」。測試檔另列。登記檔兩個 `src/lib/ui-structure/route-registry.mjs`（`mains` 與 `page` 欄寫死元件與頁面路徑）、`src/lib/ui-structure/page-subjects.mjs`，每頁各有 1 行。

### requests/(list) 網址 `/requests`
- 保留程式：`src/lib/case-create/businesses.ts:126,127`、`src/lib/case-create/submit.ts:21`、`src/lib/property-case-entry.ts:134`、`src/lib/nav/requests.ts:6`（選單）、`src/components/case-detail/CaseCoOwnerConsent.tsx:99`（沒有 requestId 時的連結）、`route-registry.mjs:52`、`page-subjects.mjs:67`
- E2E：`e2e/flows/dev-server-reload.e2e.ts:15`、`mandate-request.e2e.ts:41,58,153`、`mandate-request-decision.e2e.ts:61,75,114`、`e2e/visual/mandate-request-decisions.e2e.ts:90`、`e2e/visual/mandate-requests.e2e.ts:88`
- 手冊：`docs/manual/flows/management-mandate.md:38,66,117,210,223`、`master-lease.md:33,168`、`proxy-request.md:51,117,125,201`、`getting-started/navigation.md:40`
- 單元測試（src，7 檔以上）：`src/lib/nav.test.ts`、`case-create/businesses.test.ts`、`case-create/submit.test.ts` 等。`/requests` 相關測試共 23 個檔、62 處（第 5 節）

### requests/[id]/(detail) 網址 `/requests/{id}`
- 保留程式：`src/lib/mandate-requests/establish-notice.ts:82`（通知連結）、`src/lib/owner-overview-messages.ts:47`、`src/lib/property-case-entry.ts:122`、`src/lib/mandate-requests/practice-detail.ts:167`、`src/lib/case-create/submit.ts:21`、`src/components/case-detail/CaseCoOwnerConsent.tsx:99`、`src/components/mandate-requests/RequestLinkPage.tsx:144`（登入前連結頁，給 `/request/[code]` 用）、`route-registry.mjs:54`、`page-subjects.mjs:68`
- 通知資料庫函式：`db/migrations/0080_mandate_requests.sql:466,683,766,842,1084`（寫入通知的 `link_path = '/requests/' || id`），另 `:573` 的註解。通知連結指到這頁
- 代辦申請未送出時導向 `/requests/proxy/{id}`：`requests/[id]/(detail)/page.tsx:28`（本頁）
- E2E：`e2e/flows/five-businesses.e2e.ts:121`、`mandate-request.e2e.ts:137,147,170,276`、`mandate-request-decision.e2e.ts:82,120,148,160,175,189,205,214`、`e2e/visual/mandate-request-decisions.e2e.ts:97,103,110,116,122,129,137,143`
- 手冊：`management-mandate.md:97`、`master-lease.md:39,49`、`proxy-request.md:135,187`、`nodes/notifications.md`（6 處，未逐行）
- 單元測試：`src/components/mandate-requests/OwnerRequestDetail.test.ts` 等（第 5 節）

### requests/new 網址 `/requests/new`
- 保留程式：`route-registry.mjs:61`、`page-subjects.mjs:69`
- E2E：`e2e/flows/mandate-request.e2e.ts:41,205,290`
- 手冊：`management-mandate.md:38` 附近的「產生申請連結」步驟（以「按『產生申請連結』」描述，無網址）

### requests/proxy/[id] 網址 `/requests/proxy/{id}`
- 保留程式：`route-registry.mjs:62`、`page-subjects.mjs:70`。其餘連結都在 B 組元件內（`RequestList.tsx:104`、`proxy-request-view.ts:94`）
- E2E、scripts：沒有查到
- 手冊：`docs/manual/flows/proxy-request.md:117,204`
- 單元測試：`src/components/proxy-requests/proxy-request-screens.test.ts`、`proxy-request-view.test.ts`（只測 B 組檔，檔會一起刪）

### requests/proxy/new 網址 `/requests/proxy/new`
- 保留程式：`route-registry.mjs:63`、`page-subjects.mjs:71`
- E2E、scripts、手冊：沒有查到網址

### inquiries/(list) 網址 `/inquiries`
- 保留程式：`src/lib/nav/inquiries.ts:5`（選單）、`route-registry.mjs:42`、`page-subjects.mjs:57`
- E2E：`e2e/flows/dev-server-reload.e2e.ts:15`、`e2e/flows/usability.e2e.ts:222`、`e2e/walkthrough/self-rental.walk.ts:536`
- 手冊：`docs/manual/getting-started/navigation.md`（以 `/inquiries` 列在選單表，行號未逐行查）

### inquiries/[id]/(detail) 網址 `/inquiries/{id}`
- 保留程式：`src/lib/inquiries/submit.ts:67`（`const linkPath = \`/inquiries/${inquiryId}\``，站內通知的連結）、`route-registry.mjs:43`、`page-subjects.mjs:58`
- E2E：`e2e/flows/usability.e2e.ts:223`（`waitForText: '詢問內容'`）
- 單元測試：`src/app/api/inquiries/inquiries.route.test.ts:78`（斷言通知的 `link_path`）

### desk/(list) 網址 `/desk`
- 保留程式：`src/lib/nav/practice.ts:7`（`DESK_HREF`）、`src/lib/ui-copy/pages.ts:491,559`（文字檢查登記）、`route-registry.mjs:38`、`page-subjects.mjs:53`
- E2E：`e2e/baseline/mil-180-desk.baseline.ts:78,79`、`mil-185.baseline.ts:148`、`baseline/pages.ts:74`、`e2e/flows/design-system-copy.e2e.ts:29,47,90`、`design-system-info.e2e.ts:63,87,171`、`design-system-settings.e2e.ts:163`、`ownership-review.e2e.ts:50`、`e2e/setup/auth.setup.ts:13`（暖機）、`e2e/walkthrough/self-rental.walk.ts:396`
- scripts：`scripts/ci/demo-walkthrough-core.mjs:138`（`pathname === '/desk'` 回 `'desk'`）、`demo-walkthrough-core.test.mjs:450-455`、`workflows-demo-walkthrough.test.mjs:156`
- 手冊：`docs/manual/roles/desk.md`（10 處）

### desk/items/[id] 網址 `/desk/items/{id}`
- 保留程式：`src/lib/practice-entities/display.ts:47`（`reviewHref`，列表連結）、`route-registry.mjs:40`、`page-subjects.mjs:55`
- E2E：`e2e/baseline/mil-180-desk.baseline.ts:80-83`、`mil-185.baseline.ts:149,150`、`baseline/pages.ts:75,76`、`e2e/setup/auth.setup.ts:13`
- 單元測試：`src/lib/practice-entities/display.test.ts:82`、`record-order.test.ts`

### desk/ownership/[id] 網址 `/desk/ownership/{id}`
- 保留程式：`src/lib/practice-entities/display.ts:45`、`route-registry.mjs:41`、`page-subjects.mjs:56`
- E2E：`e2e/baseline/mil-180-desk.baseline.ts:84,85`、`e2e/setup/auth.setup.ts:13`
- 單元測試：`src/lib/practice-entities/display.test.ts:81`

### desk/co-owner-consents/[id] 網址 `/desk/co-owner-consents/{id}`
- 保留程式：`src/lib/practice-entities/display.ts:46`、`src/lib/ui-copy/pages.ts:492,571`（頁面文字檢查，列了 `desk-view.ts` 與 `review.ts`）、`route-registry.mjs:39`、`page-subjects.mjs:54`
- E2E：`e2e/flows/design-system-info.e2e.ts:19,64,88`（以列表連結進入）、`e2e/helpers/info-layout-coverage.ts:8`（資訊頁版型覆蓋表，這頁是其中一筆）
- 單元測試：`src/lib/ui-copy/registry.guard.test.ts:58`、`src/lib/practice-entities/display.test.ts:80`

### practice/(page) 網址 `/practice`
- 保留程式：`src/lib/nav/practice.ts:6`（選單）、`src/lib/practice-entities/notify.ts:15`（補件通知信的頁面路徑，信件本文連到這頁：`notify.ts:44`）、`src/lib/property-case-entry.ts:20`（無法建案時的導向）、`route-registry.mjs:46`、`page-subjects.mjs:61`。B 組元件內也有三處（`PracticeRequestDetail.tsx:306`、`RequestNewPage.tsx:128`、`ProxyRequestNewPage.tsx:69`）
- E2E：`e2e/baseline/mil-185.baseline.ts:146,197`、`baseline/pages.ts:72`、`e2e/flows/practice.e2e.ts:18`、`mandate-request-decision.e2e.ts:194`（斷言連結 `href="/practice"`）、`e2e/setup/auth.setup.ts:13`
- 手冊：`management-mandate.md:210`、`docs/manual/roles/` 內的「前往執業主體」說明（未逐行）

### practitioner/(page) 網址 `/practitioner`
- 保留程式：`src/lib/nav/practitioner.ts:6`、`src/lib/practitioners/notify.ts:16`（補件通知信連結，`:36`）、`route-registry.mjs:47`、`page-subjects.mjs:62`
- E2E：`e2e/baseline/baseline.baseline.ts:619,630,648,683,692`、`mil-185.baseline.ts:147`、`baseline/pages.ts:73`

### payment-accounts/(list) 網址 `/payment-accounts`
- 保留程式：`src/lib/nav/payment-accounts.ts:7`、`route-registry.mjs:45`、`page-subjects.mjs:60`
- E2E：`e2e/flows/dev-server-reload.e2e.ts:15`、`e2e/baseline/pages.ts:67`
- scripts：`scripts/ci/demo-acceptance.mjs:312,315` 只呼叫 `/api/payment-accounts`（API 保留），不受影響

### settings/members/(list) 網址 `/settings/members`
- 保留程式：`src/lib/nav/members.ts:8`、`route-registry.mjs:95`、`page-subjects.mjs:86`
- E2E：`e2e/flows/dev-server-reload.e2e.ts:15`、`e2e/flows/usability.e2e.ts:225`、`e2e/baseline/mil-185.baseline.ts:145`、`baseline/pages.ts:69`

### 其他說明
- `.github/` 沒有查到任何這 15 個網址。
- `src/components/case-list/`、`src/components/design-system-settings/`、`src/components/rent`（前台）沒有查到這些網址（只搜了 `case-list`、`design-system-settings`、`rent`、`tenant`、`sign` 目錄）。
- `e2e/flows/usability.e2e.ts` 與基準檔 `e2e/flows/usability-baseline.json`：我只確認 `usability.e2e.ts:222-225` 列了詢問與成員頁；基準檔未讀，不確定其中有哪些頁。
- 手冊 `docs/manual/` 內帶網址的行共 50 處、9 個檔：`roles/desk.md` 10、`getting-started/navigation.md` 8、`flows/management-mandate.md` 7、`flows/proxy-request.md` 7、`flows/master-lease.md` 6、`nodes/notifications.md` 6、`roles/owner.md` 3、`nodes/drafting.md` 2、`flows/managed-lease.md` 1。這個數字是 7 組網址合併計算（只算反引號內的網址），沒有拆成每頁。
- `e2e/baseline/pages.ts` 的 `sources` 欄直接列 B 組的頁與元件檔名（`:67,69,72-76`），刪檔後該清單指到不存在的檔。

## 5. 附錄：伺服器也有的規則（畫面只是提早提示，不是問題）

1. 只有組織管理員能接受、不接受：畫面 `PracticeRequestDetail.tsx:261` ↔ `src/app/api/mandate-requests/[id]/accept/route.ts:40`、`decline/route.ts:25`（動作 `request.accept`、`request.decline`）
2. 只有「待業者接受」能回覆：`view.ts:208` ↔ `accept/route.ts:50-51`、`decline/route.ts:32-33`（409 `not_pending`）
3. 接受必須指派合格管理人員（無人時停用）：`PracticeRequestDetail.tsx:264` ↔ `accept/route.ts:42-44,52-55`
4. 只有「已接受」能結束，業者限管理員、屋主限 admin 與 staff：`view.ts:213` ↔ `end/route.ts:30-39`
5. 只有待屋主確認能重新產生連結：`PracticeRequestDetail.tsx:253` ↔ `link/route.ts:27-29`（`reissueRequestLink` 回 `not_open`）。畫面端的狀態判斷見 G3
6. 屋主送出必須選單位、單位必須可選、必須先同意告知：`OwnerRequestFlow.tsx:518` ↔ `submit/route.ts:45,52-60,77-80`
7. 屋主只能在業者接受前收回：`view.ts:223` ↔ `withdraw/route.ts:35-40`
8. 確認代填資料時告知版本過期要重讀：`OwnerRequestFlow.tsx:258` ↔ `confirm-draft/route.ts:53-54`
9. 產生連結：種類必須是已驗證業別、代填資料格式：`RequestNewPage.tsx:156` ↔ `mandate-requests/route.ts:47-60`
10. 代辦申請：屋主姓名必填且 100 字內、代填資料必填：`ProxyRequestNewPage.tsx:200-207` ↔ `proxy-requests/route.ts:50-55`
11. 重發與作廢代辦連結的狀態限制（待屋主確認、屋主未確認、未過期）：`proxy-request-view.ts:38-40` ↔ `0090_proxy_requests.sql:275-279,326-330`。謄本條件不在這裡，見 F4
12. 看屋時間格式、必須晚於現在、地點 200 字內：`InquiryViewingCard.tsx:21-30` 用同一個函式 `parseViewingInput`（`src/lib/inquiries/viewing-input.ts:36-48`）↔ `viewing/route.ts:37-40`
13. 看屋只有「新」與「已聯絡」且聯絡資料未刪能改；已過的看屋不能取消：`viewing-input.ts:7`、`display.ts:68-76` ↔ `src/lib/inquiries/viewing.ts:51,63,66`、`viewing/route.ts:23-24`
14. 擬約：詢問必須屬於組織、未擬約、聯絡資料未刪：`display.ts:105-119` ↔ `src/app/api/contracts/route.ts:55`（說明）、`src/lib/inquiries/repository.ts:74-83`（只讀了說明與查詢，未讀完整檢查）
15. 共有人同意書審核全部規則：見第 3 節「逐項確認」
16. 業別核對：不是相符須寫判定理由 `DeskItemPanel.tsx:307` ↔ `practice-entities/rules.ts:135`；營業項目不符回 422 ↔ `check/route.ts:35-40`；登記狀態不是核准設立 ↔ `check/route.ts:41-42`
17. 統編認領：理由必填且 500 字內 `DeskItemPanel.tsx:361` ↔ `practice-entities/flows.ts:127-129`；仍有已驗證業別時不能改歸屬 ↔ `claim/route.ts:33-34`
18. 證書核對：相符須登錄效期 `CredentialReviewPanel.tsx:277` ↔ `practitioners/rules.ts:178`；不是相符須寫理由 `:293` ↔ `rules.ts:162`；專任阻擋 `:117-122` ↔ `credential-check/route.ts:28-31`
19. 出租權源判定：理由必填 `OwnershipReviewPanel.tsx:387-390` ↔ `src/lib/ownership/forms.ts:196-197`；所有權部規則（列印日期、登記日期、原因發生日期）`RosterEditor.tsx:108-124` ↔ `src/lib/ownership/roster.ts:229-237`；所有權變更需第二道確認 ↔ `decision/route.ts:58-59`；已判定 ↔ `:70-71`
20. 修正建號：核准兩項都須相符 `RekeyReview.tsx:311-317` ↔ `rekey-decision/route.ts:49-50`；核准被擋 ↔ `:47-48`
21. 衝突決定：被擋原因與第二道確認 `ConflictDecision.tsx:213-244` ↔ `conflict-decision/route.ts:52-55`
22. 業別送件：只有 admin 與 staff（`canSubmit`）、已驗證不可再送、檔案數與大小：`PracticePanel.tsx:145-186` ↔ `practice/licenses/route.ts:22,33-36,53-58`
23. 結束任職：已驗證才可、限管理員與本人：`EmploymentList.tsx:85` ↔ `practitioner/employments/[id]/end/route.ts:25-28`
24. 證書登錄須先同意個資告知：`PractitionerPanel.tsx:194` ↔ `practitioner/certificates/route.ts:58-59`
25. 謄本上傳：副檔名、大小、所有權人 100 字、取得時間不得晚於現在、信託四項：`OwnershipPanel.tsx:80-86,324-358`、`TranscriptFields.tsx:56-62` ↔ `src/lib/ownership/forms.ts:74-109`
26. 收款帳戶：有分錄引用後持有人與末四碼不能改、收款方式不能改、已停用不能改、持有人須在候選內：`PaymentAccountList.tsx:167-180,186,192,201,246` ↔ `src/lib/payment-accounts/repository.ts:206-218`
27. 成員：只有 admin 能邀請、改角色、移除；至少保留一位管理員：`MembersPanel.tsx:51` ↔ `api/org/members/[userId]/route.ts:21,33,52`

## 6. 查證狀態

### 讀了全文
- 15 個 `page.tsx`：`src/app/requests/(list)`、`requests/[id]/(detail)`、`requests/new`、`requests/proxy/[id]`、`requests/proxy/new`、`inquiries/(list)`、`inquiries/[id]/(detail)`、`desk/(list)`、`desk/items/[id]`、`desk/ownership/[id]`、`desk/co-owner-consents/[id]`、`practice/(page)`、`practitioner/(page)`、`payment-accounts/(list)`、`settings/members/(list)`
- 元件（`page-components.md` 列在 B 組下的全部檔，B 組外的共用基礎元件沒讀）：`mandate-requests/` 的 `RequestList`、`OwnerRequestDetail`、`OwnerRequestFlow`、`OwnerRequestSteps`、`OwnerTranscriptStep`、`PracticeRequestDetail`、`PrincipalNoticeBlock`、`RequestLinkPanel`、`RequestPartiesSection`、`RequestUnitsSection`、`DraftContractEntry`、`DraftFields`、`RequestNewPage`；`ContractNotice`、`OwnershipPanel`、`StatusTag`、`AnchorFields`、`ownership/TranscriptFields`、`ownership/trust.ts`、`ownership/CoOwnerConsentPanel`、`inspection/ConfirmButton`、`inspection/confirm-outcome.ts`；`proxy-requests/` 全部 9 檔；`InquiryList`、`InquiryDetail`、`InquiryViewingCard`；`DeskQueue`、`CredentialReviewPanel`、`DeskItemPanel`、`desk/EvidenceCard`；`CoOwnerConsentReviewPanel`；`PracticePanel`、`EmploymentList`；`PractitionerPanel`；`PaymentAccountList`；`MembersPanel`；`OwnershipReviewPanel`、`ownership/OutcomeConfirm`、`RegistrationFacts`、`RekeyReview`、`RosterEditor`、`RosterReview`、`RosterTable`、`ownership/conflict/` 全部 10 檔
- 規則與載入：`src/lib/mandate-requests/page-load.ts`、`view.ts`、`practice-detail.ts`、`owner-steps.ts`；`src/lib/proxy-requests/page-load.ts`、`stage.ts`；`src/lib/inquiries/page-load.ts`、`display.ts`、`viewing-input.ts`；`src/lib/practice-entities/desk-load.ts`、`page-load.ts`；`src/lib/ownership/co-owner-desk-load.ts`、`desk-load.ts`；`src/lib/practitioners/page-load.ts`；`src/lib/payment-accounts/load.ts`；`src/lib/orgs/members-load.ts`；`src/lib/co-owner-consent/desk-view.ts`；`src/lib/ownership/conflict-repository.ts:188-202`（部分，見下）
- API route 全文：`mandate-requests/[id]/{accept,decline,end,link,submit,withdraw,confirm-draft,principal-notice}`、`mandate-requests/[id]/route.ts`、`mandate-requests/route.ts`、`proxy-requests/route.ts`、`proxy-requests/[id]/{link,contact-link}`、`inquiries/[id]/route.ts`、`inquiries/[id]/viewing/route.ts`、`desk/items/[id]/{check,claim,credential-check}`、`desk/co-owner-consents/[id]/{decision,end,route,file}`、`desk/ownership/[id]/{decision,contacts,rekey-decision,conflict-decision}`、`practice/licenses`、`practitioner/me`、`practitioner/employments/[id]/end`、`payment-accounts/[id]`、`org/members/[userId]`
- 資料庫：`db/migrations/0100_co_owner_consents.sql:1225-1364`、`0090_proxy_requests.sql:247-339`

### 讀了部分（只讀到下列範圍或用搜尋看過）
- `src/lib/ownership/conflict.ts:60-78`、`conflict-repository.ts:188-202`、`db/migrations/0075_ownership_conflicts.sql:196-274`
- `src/lib/ownership/co-owner-desk.ts`、`src/lib/co-owner-consent/review.ts`、`src/lib/practice-entities/rules.ts`、`practitioners/rules.ts`、`practice-entities/flows.ts`、`practitioners/flows.ts`、`ownership/forms.ts`、`ownership/roster.ts`、`payment-accounts/repository.ts`、`payment-accounts/input.ts`、`inquiries/repository.ts`、`inquiries/viewing.ts`、`practitioners/me.ts`：只看搜尋命中的行與前後文
- `src/app/api/practitioner/certificates/route.ts`、`api/org/members/route.ts`、`api/payment-accounts/holder-options/route.ts`、`api/practice/registration/route.ts`：只看搜尋命中的行
- `src/app/api/contracts/route.ts`：只看 `inquiry_id` 相關的說明行
- E2E、scripts、手冊、測試檔：只看搜尋命中的行，沒讀全文

### 沒讀、不確定
- 這些 route 存在（Glob 看到），內容沒讀：`desk/queue`、`desk/items/[id]`（GET）、`desk/credentials/[id]`、`desk/ownership/[id]`（GET）、`desk/ownership/[id]/{preview,conflict,conflict-preview,conflict/file,file}`、`inquiries/route.ts`、`mandate-requests/{unit-options,manager-candidates,[id]/transcript}`、`mandate-requests/[id]/units/[unitId]/co-owner-consents/**`、`practitioner/{certificates,consent,employments,employments/[id]/consent-letter}`、`payment-accounts/{route,holder-options,[id]/deactivate}`、`org/{members,invitations/[id]}`。因此「屋主端共有人同意書面板」（`CoOwnerConsentPanel`）與 `lib/co-owner-consent/panel-text.ts` 的規則是否伺服器也有，我沒逐條查，**不確定**。
- 範本下載連結 `templateDownload(kind)`（`CoOwnerConsentPanel.tsx:110`）指向的檔案位置，我沒查，**不確定**那個檔是否在 B 組刪除範圍內。
- `src/lib/ownership/decision-flow.ts`、`rekey-flow.ts`、`conflict-api.ts`、`conflict-form.ts`、`outcome-display.ts`、`roster-form.ts`、`rekey-display.ts`：我只確認它們在 `src/lib`（刪頁後還在），沒讀內容。這幾個檔承載審核台的預覽與錯誤分類流程。
- `proxy-requests/[id]/contact-link` 的資料庫函式 `issue_proxy_contact_link` 本體我沒讀，只讀 route 說明（`route.ts:14-18`）。
- `scripts/ci/demo-acceptance*` 沒有查到這 15 個網址，但我只用關鍵字搜尋，沒讀全檔。
- 搜尋用的模式是「引號或括號緊接網址」與 `%2F` 編碼。以別種拼接方式組出的網址（例如字串變數相加）可能漏掉。
- 單元測試中「連到這些網址」的檔數（`/requests` 為 23 檔 62 處）只算 `/requests` 一組，其他 6 組網址的測試沒有逐一統計。
