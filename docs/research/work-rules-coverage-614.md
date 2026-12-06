# 工作規則與 repo 規則檔的對照（#614）

結論：三批共 319 條，已有 125 條，沒有 104 條，與規則檔矛盾 2 條，已過時 88 條。「沒有」分成 14 組，「矛盾」是 1 組。矛盾的那一組只有一個主題：什麼情況下主控必須先問使用者。

| 批 | 條數 | 已有 | 沒有 | 與規則檔矛盾 | 已過時 |
| -- | -- | -- | -- | -- | -- |
| 工作規則簿（有效 94 條，加 P-082、P-091） | 96 | 45 | 31 | 0 | 20 |
| 舊記憶檔 | 39 | 17 | 12 | 0 | 10 |
| 交接文件 | 184 | 63 | 61 | 2 | 58 |
| 合計 | 319 | 125 | 104 | 2 | 88 |

## 範圍與方法

### 比對的三批

- 工作規則簿：共用筆記 `decision-ledger/register-rules.jsonl` 裡 status 是「有效」的 94 條，加 `register-product.jsonl` 的 P-082、P-091。條目用 `W-` 編號。
- 舊記憶檔：#614 的兩則留言，共 39 個檔。一個檔算一條，用檔名稱呼。
- 交接文件：#614 的「交接文件裡的工作規則」留言，共 184 條。沿用留言的編號，寫成 H1 到 H184。

### 對照的規則檔

- `AGENTS.md`
- `scripts/hooks/skill-flow/README.md`、`skill-map.json`，以及 README 指到的派工範本 `dispatch-template.md`
- `docs/agents/` 的檔：`workflow.md`、`implementing.md`、`environment.md`、`pr-review.md`、`pm-dashboard.md`、`proof-registry.md`、`error-log.md`、`manual-diagrams.md`、`domain.md`、`issue-tracker.md`、`triage-labels.md`
- `.claude/skills/` 的專案 skill。有關的只有 `backoffice-ui`。其他是外來的 skill，沒有這個 repo 的工作規則。

規則檔讀的是 `origin/dev`（2026-12-07，`9b9f6916`）。

### 四類的判斷

- 已有：規則檔有相同的內容。只有一部分相同時，標「部分」，並寫出缺的部分。
- 沒有：規則檔沒有，也查不到後來的決定取代它。
- 與規則檔矛盾：規則檔寫法不同，而且查不到後來的決定說明以哪一邊為準。
- 已過時：後來的決定已經取代它。每一條寫出取代它的票或檔與段落。

先後的判斷用日期。交接文件的日期取自各節標題，機制票的日期取自 GitHub 的建立與關閉時間。

### 限制

- 交接文件的 184 條是子代理的摘要。這份報告只重讀了下列原文：`ux-line-handoff-v4-copy.md` 第 1 到 60 行，`skill-line-handoff.md` 第 10 到 12 行與第 100 到 107 行，`asset-direction-handoff-v13.md` 第 24 到 26 行與第 78 到 81 行，`top-controller-handoff.md` 的各節標題與第 575、638、789、910、1366、1367 行。其餘照摘要判斷。
- 一個記憶檔常含多條規則。表裡只給一個主要分類，其他部分寫在備註。
- 產品的決定不在這張票的範圍，由 #610 與產品地圖處理。記憶檔裡的產品內容只在備註寫出歸屬。

## 與 #599 地圖定案重疊的條目

照 #614 的「已知的事實」，重疊時以地圖 #599 的定案為準。下列條目的分類已照它判斷，表格裡另標「#599」。

| #599 的定案 | 重疊的條目 | 結果 |
| -- | -- | -- |
| 自動記憶關掉、來源只有票與 repo（#605「兩項設定」、#608 第 1、2 點） | W-108、`decision-register-single-source`、H30、H49、H181。39 個記憶檔本身也是。 | W-108、`decision-register-single-source`、H30 已有。H49、H181 已過時。 |
| 主控的對話上限（#605 定 15 萬 token，#658 的 R-06 改成 30 萬） | W-027、W-104、`controller-handoff-line-400k`、`phase1-dispatch-rules-v3`、H10、H11、H82、H83 | W-027 已有。其餘已過時。 |
| 出錯變檢查（#605） | W-047、W-107、W-109、H48、H64 | W-109 已過時。其餘已有。 |
| 證明清單（#604） | W-041 到 W-046、`pm-dashboard-reporting`、H28、H32、H59、H69、H70、H156 | W-041 到 W-046 與記憶檔已有。H 開頭的已過時。 |
| 定案簿停用、設計圖冊（#607） | W-064、W-106、`design-atlas-single-source`、H49 | W-064 與記憶檔已有。W-106、H49 已過時。 |
| 換對話與交接文件（#608） | W-026、W-028、W-029、`handoff-detach-and-archive-predecessor`、H12、H14、H34、H57、H67、H78 到 H84、H90、H97、H100、H113、H114、H157、H168 | 全部已過時。 |
| 產圖時問使用者（#624） | W-055 到 W-058、`explain-with-demo-or-diagram`、H36、H45 | 全部已過時。 |
| 地圖之後的分工（#698） | W-014、W-015、W-032、W-033、W-037、W-038、W-099、W-100、W-101、`dispatch-session-or-subagent`、`follow-recommendations-by-default`、`user-role-product-manager`、H29、H41、H42、H43、H52、H120、H121、H145、H146 | W-015、W-100、W-101、兩個記憶檔與 H41、H43、H52、H120、H121、H145、H146 已過時。其餘已有。 |
| 決定查核（#609） | W-047、H48 | 已有。 |

## 與規則檔矛盾：1 組

### C1 什麼情況下主控必須先問使用者

規則檔的寫法：`docs/agents/workflow.md`「分工」寫「主控只在兩種情況停下來找使用者」：缺一個需求的決定，以及做完交證明。依據是 #698 第 8 條（2026-12-06）。

舊的寫法另外列出必須先問的事，而且規則檔都沒有：

| 條目 | 內容 | 出處 |
| -- | -- | -- |
| H5 | 只有付費、刪資料、對外發佈、改分支保護才先問使用者。 | `skill-line-handoff.md` 第 104 行原文：「會先找使用者的情況只有：要付費、要刪資料、要對外發佈、要改分支保護設定。」`ux-line-handoff-v4-copy.md` 第 52 行另列合約與法律用詞、產品範圍。 |
| H6 | 刪除、強制推送、刪遠端分支，都要使用者親自同意。 | `ux-line-handoff-v4-copy.md` 第 55 行。 |

同一個主題也出現在下列記憶檔。它們的主要分類在別處，這一點併入這一組：

- `merge-verified-branches-directly`、`follow-recommendations-by-default`、`user-role-product-manager`：付費、刪資料、對外發佈三類仍先問。`user-role-product-manager` 另寫合併 PR 被權限分類器擋下時，仍要使用者同意一次。
- `ux-decide-by-guidelines`：只有合約或法律用詞、付費、刪資料、對外發佈、產品範圍才問。

判為矛盾的理由：

- #698 第 8 條比這些條目晚，但沒有提到付費、刪除與對外發佈。查不到它是否有意拿掉這幾類。
- #607 第 6 點與 #608 第 6 點寫「刪除一律等使用者說『刪』才做」。這兩點的對象是共用筆記、定案簿與舊記憶檔，不是一般的刪除。
- `docs/agents/error-log.md` 有一筆 2026-12-06 的出錯：清理 worktree 時移除約 25 個別的對話的 worktree，類別是「沒用對工具」。

要問使用者的一題：主控停下來找使用者的情況，除了 #698 的兩種，要不要加上付費、刪除（含強制推送與刪遠端分支）、對外發佈、改分支保護？建議加上。理由：這幾類做了就難以復原。

## 沒有：14 組

每一組是一次對話問得完的量。每組列出條目、內容與查過的規則檔。「repo 外已有」指內容寫在使用者的全域設定，不在 repo。

### G1 文字風格與 emoji：repo 外已有（9 條）

查過的規則檔：`AGENTS.md`「語言」「需求文字的用詞」。規則檔沒有 emoji 禁令，也沒有指到輸出風格。這些內容寫在 `~/.claude/CLAUDE.md` 與 `~/.claude/output-styles/ste100-zh-tw.md`。

| 條目 | 內容 | 備註 |
| -- | -- | -- |
| W-002 | 回覆禁止使用 emoji。 | repo 外已有。 |
| W-003 | STE100 不做成 skill，做成輸出風格。 | repo 外已有。 |
| W-004 | STE 字典與 eli5 讓全域都能用。 | repo 外已有。 |
| W-005 | STE 字典僅供個人使用，不商用。 | repo 外已有。 |
| W-010 | 開 issue 不用處理 STE 檢查。 | 與 #620 第 3 題（W-009）同一題。 |
| W-012 | 與 mattpocock 的規範重疊時，以 mattpocock 為主。 | repo 外已有。 |
| `no-emoji-overrides-skill-format` | 禁用 emoji，skill 格式裡的 emoji 也換成文字。 | repo 外已有。 |
| H3 | 要求子代理先讀 `ste100-zh-tw.md`。 | repo 外已有（全域設定要求派工時寫明）。 |
| H106 | 派工單要求交回前逐句數字數，列出刪掉的舊內容。 | 句長規則在輸出風格。 |

要問的事：這一組要寫進 `AGENTS.md`，或維持只在全域設定？

### G2 只對某一次有效的指示（9 條）

這些條目當時只針對一件工作。規則檔沒有，也沒有後來的決定取代它們。做法能比照 #619，整批給使用者看一次。

| 條目 | 內容 |
| -- | -- |
| W-006 | 翻譯 STE 字典時，以資訊產業與商業的角度處理。 |
| W-011 | 移除 adhd skill 與用到它的地方。 |
| W-023 | 2026-11-30 的 UX 對話與另一個對話協作。 |
| W-076 | 2026-07-23 安裝的 skill 不同步進 repo。 |
| W-085 | 觸發補送排程要有不必手動的方式。工作規則簿註明指涉不明。 |
| W-096 | 2026-11-28 當晚完成後台全部功能，不降低品質。 |
| W-105 | 找出減少用量至少 50% 的方式。現行的省花費做法在 `workflow.md`「兩個省花費的做法」。 |
| H94 | 票把頁改名時，修正的定案加「連結文字等於新 H1」。 |
| H144 | 第一次真實部署前，先推一個驗證過的 commit。 |

### G3 操作手冊的寫法（9 條）

查過的規則檔：`docs/agents/manual-diagrams.md` 只管手冊的圖。repo 沒有手冊文字的寫作規則。#619 的「操作手冊的內容方針」12 條（P-186 到 P-205、P-267）是同一個主題，建議同一次對話問。

| 條目 | 內容 |
| -- | -- |
| W-066 | 為 demo 補的內容與示範帳號，不混進正式手冊。 |
| W-067 | 手冊寫成正式給使用者看的內容。 |
| W-068 | 用「你就能」，不用「你才能」。 |
| W-069 | 不寫路由，寫模組與功能名稱。 |
| W-070 | 步驟不用「你做：」「等平台」。 |
| W-071 | 貼近真實使用者的需求，用客戶成功的角度評估。 |
| `user-manual-formal-content` | 上面六條的來源，另含身分層與功能層互連、同一操作只寫一次、改架構前先給架構圖。「圖不寫文字版」已在 `manual-diagrams.md`「專案規則」。 |
| H77 | 手冊用客戶成功的角度評估，不逐項問使用者。 |
| H115 | 給屋主或承租人看的文字，主控自己讀一次。 |

### G4 法律題的處理（4 條）

查過的規則檔：只有 `dispatch-template.md` 規定類別寫「法律」時起點必須是完整流程。查法律的順序與「找不到時怎麼辦」都沒有寫。#620 第 1 題（W-093 對 W-094）是同一個主題，建議同一次對話問。

| 條目 | 內容 |
| -- | -- |
| W-091 | 法律允許物件有多個擁有者時，完全照法律做，不請法務確認。 |
| W-094 | 任何和法律有關的內容，先查法律。找不到再列給使用者。 |
| `follow-statute-no-legal-hedge` | 有明文照做，不標「待法務確認」。沒有明文時，主控選最不會違法的做法。 |
| H87 | 法律題先查一手來源。有明文照做，沒有就選最不會違法的做法。 |

### G5 建議之前先查證（4 條）

查過的規則檔：README 的 R-01（引用 Matt 的檔要讀全文）與 R-02（提案與定案要有「依據」段）只管引用與依據段。「建議前先查證」「錯了第一句就說」沒有寫。

| 條目 | 內容 |
| -- | -- |
| W-052 | 主控不必迎合使用者。 |
| `verify-before-recommending` | 建議送出前先查證。引用前任的調研要再核對。錯了第一句就說。用身分說明誰能做什麼。 |
| H85 | 回答前先查證，不憑印象。不知道的流程派子代理查程式碼。 |
| H107 | 寫手的派工單先給事實與出處。查不到的不寫，列在回報。 |

### G6 提問與提案前的想法（6 條）

查過的規則檔：`workflow.md`「提問的用語」與「畫圖的流程」。它們只管選項怎麼寫。

| 條目 | 內容 | 備註 |
| -- | -- | -- |
| H47 | 不要一題一題問使用者架構。 | 要和 `grilling` 的逐題追問一起看。 |
| H86 | 一次問三題以內，每題附建議。 | |
| `signing-checklist-and-statutory-names` | 先把規則查完整，主控提出一套涵蓋全部情境的設計，再討論。 | 產品的部分已由 #612 移交 #586、#587。 |
| H71 | 使用者說設計「怪」時，先假設使用者是對的。 | |
| H72 | 提建議前，先想攻擊者與會被打擾的人。 | 產品的原則在 ADR-0028。 |
| `asset-centric-flow-decisions` | 上面兩條的來源。 | 產品的部分在 ADR-0027、ADR-0028、ADR-0029、ADR-0031。 |

### G7 調研與提案的呈現（7 條）

查過的規則檔：`skill-map.json` 有 `deep-research` 與 `research`，沒有規定調研結果的呈現方式。#620 第 2 題（W-049，提案要顧問級細節）是同一個主題，建議同一次對話問。

| 條目 | 內容 |
| -- | -- |
| W-050 | 調研結果附競品的商模與系統設計，橫向對比，用 eli5。 |
| W-051 | 提案用 pptx skill，設計系統先用預設，標題不用譬喻。 |
| `proposal-style-mckinsey` | 提案像顧問公司：看得到模組，時程用甘特圖，有競品對比表。 |
| `front-site-direction` | 看過的競品頁面存檔重用，不重爬。先做能點的示意，再寫規格。產品的部分在 ADR-0102，前台設計 skill 已移交 #572。 |
| P-082 | 這個專案就是 Rent-Poc 的延伸，不用特別強調演進。 |
| P-091 | 照使用者的假設規劃與設計，設計前先做市場調研，知道商業風險。 |
| H127 | 調研子代理只寫一個檔、不 commit，主控審過後提交。 |

### G8 設計原則與品質（5 條）

查過的規則檔：沒有。產品的骨幹在 ADR-0094，但「寫規格前先問三件事」「自己加的預設不做」沒有寫進規則檔。

| 條目 | 內容 |
| -- | -- |
| W-097 | 開發要好維護，不要改 A 錯 B。 |
| W-098 | 重點是完整。分階段做，但地基先打好。 |
| `no-overdesign-backbone-first` | 先定骨幹，一個節點一個模組。要求分成法律要求、骨幹需要、自己加的，自己加的預設不做。 |
| H159 | 同上，派工前檢查有沒有重複的機制。 |
| H176 | 根治優先於趕進度。 |

### G9 對話的封存、worktree 與 git 操作（9 條）

查過的規則檔：`implementing.md`「開工」只寫工人的開工步驟。README 沒有封存與清 worktree 的規則。`error-log.md` 有 2026-12-06 移除約 25 個別人 worktree 的出錯。

| 條目 | 內容 |
| -- | -- |
| W-024 | 工作都結束就封存對話。主控封存已完成的子對話，不可漏掉。 |
| W-025 | 工作做完移除工作樹，並封存自己。 |
| H13 | 封存被拒時照錯誤訊息重送一次，仍被拒就請使用者從側邊欄封存。 |
| H26 | 清 worktree 前確認乾淨、已推送、沒有殘留行程。先 unlock 再 remove。 |
| H7 | 主控在共用的主工作目錄工作，不切換分支。`matt-config-files-stay-original` 另寫本機資料夾必須停在 `dev`。 |
| H8 | 只讀的子代理不改檔、不切分支，用 `git show` 讀檔。 |
| H91 | 子代理不能 force push。修正分成多個 commit 時不要求重建。 |
| H161 | 子代理開分支用 `--no-track`，推送時寫完整的目的地。 |
| H169 | 命令從主 repo 執行，進 worktree 用 `git -C`。 |

### G10 用量、額度與並行（9 條）

查過的規則檔：`workflow.md`「模型的分工」「兩個省花費的做法」。名額、額度門檻與喚醒都沒有寫。

| 條目 | 內容 | 備註 |
| -- | -- | -- |
| `controller-delegates-preview-and-screenshots` | 主控不自己開預覽與截圖，派 Sonnet 子代理。預覽網址用 `localhost`，用 `127.0.0.1` 時 Next 不會 hydrate。 | 截圖存放位置在共用筆記，已停用（#608）。 |
| H23 | 實作子代理同時最多三個。 | |
| H24 | 派工前用 `get_usage` 查 5 小時額度，超過門檻只收不派。 | 門檻有 80%、85%、90% 三種寫法。 |
| H89 | 兩張票改同一批頁時，派工單寫明對方的頁不動，後收的那張解衝突。 | |
| H158 | 同一頁同一時間只有一個子代理在改。 | |
| H162 | 省 context：只載入要用的工具，大檔先 grep。 | Linear 的 `save_issue` 已不用。讀 Matt 的檔例外，R-01 要求讀全文。 |
| H165 | 額度的重置時間用 `get_usage` 的 `resetsAt` 換算。 | |
| H180 | 有子代理在跑，或要在額度重置後接續時，排定喚醒。 | |
| H184 | 不付費加額度、不升級方案，不用要付費 CI 分鐘數的做法。 | #637 記下 repo 維持公開的原因是 CI 的免費分鐘數。 |

### G11 審閱與收票（10 條）

查過的規則檔：`pr-review.md`「主控怎麼讀留言」、README「完成檢查表的內容」「步驟查證表」。下列做法沒有寫。

| 條目 | 內容 | 備註 |
| -- | -- | -- |
| H20 | 退修用 `SendMessage` 續用同一個子代理。 | `workflow.md` 只寫改圖的情況。交接文件另一處寫派新的小子代理。 |
| H22 | 修正範圍小時，主控自己看 diff，不再派一輪審查。 | |
| H88 | 派工單寫值、待查清單、回報行數上限。 | 派工範本只列 skill、票號、位置、完成條件等欄位。 |
| H92 | 審閱者最後一則訊息限 25 行，必改逐項一行，主控只讀這則。 | 和已過時的 H93 寫法相反。 |
| H99 | 複查時要求 `git diff --stat` 沒有多出來的檔。 | |
| H102 | 審閱的必改與票的驗收條件相反時，以票為準。 | |
| H105 | 兩份審閱互相矛盾時，主控自己 grep 出處定案。 | |
| H108 | 審查子代理只讀不改，回報 400 到 500 字。 | PR 不加 emoji 的部分屬 G1。 |
| H116 | 審閱時要想 demo 上能不能用。 | |
| H118 | 回報裡的「安全修正」與「偏離派工單」要逐條看。 | |

### G12 合併與 CI（9 條）

查過的規則檔：README「合併前的 CI 檢查」只查 PR 的檢查有沒有全過。下列做法沒有寫。

| 條目 | 內容 |
| -- | -- |
| H19 | 等 CI 用背景指令，不自己輪詢。`implementing.md` 寫的是 `--watch` 加 timeout，對象是工人。 |
| H130 | 多張票同時在途時，先試併或用 `git merge-tree` 預查衝突。 |
| H132 | 先收程式碼的 PR，再對文件的 PR 跑 update-branch。 |
| H134 | 台北午夜前後十分鐘不送 CI。 |
| H135 | 等 CI 時不接管線、不信 exit code，讀結果行才動作。 |
| H138 | 資料段併入後，查它有沒有讓其他在途的段失效。 |
| H140 | 決定可能被調研推翻時，先不合併。 |
| H147 | 加檢查的票最先合併。 |
| H149 | 主幹的 check 失敗時停止合併，先修到通過。 |

### G13 結案與關票（6 條）

查過的規則檔：README「檢查點與階段標記」只規定關票前要載入哪個 skill。

| 條目 | 內容 |
| -- | -- |
| H58 | 驗收通過後在 issue 留驗收紀錄，最後一行寫「留給 retro」。 |
| H61 | PR 併入 `dev` 不會自動關票，要自己關。`pr-review.md` 記下預設分支是 `main`。 |
| H65 | 結案時照實作更正規格本文，差異寫在結案留言。 |
| H150 | 結案留言寫短：合併位置、CI 結果、採用的決定、待辦。 |
| H173 | 關舊票前查它擋了哪些票，接到新票並補上驗收條件。 |
| H183 | 子代理不自己改票的狀態。 |

### G14 實作細節、環境事實與寫給 agent 的文字（8 條）

查過的規則檔：`implementing.md`、`environment.md`、`skill-map.json` 的 `writing-for-agents`。

| 條目 | 內容 | 備註 |
| -- | -- | -- |
| W-079 | 原則上都用 antd 的元件，非不得已才自訂。 | `AGENTS.md` 只指定 antd 的 props 查 `antd` skill。 |
| `dev-stage-no-legacy-data` | 開發階段不保留舊資料，規格不寫搬移與雙寫，但要建好示範資料與測試種子。 | |
| H128 | 改了回傳的形狀時，grep 所有 `*.pg.test.ts` 的斷言一起改。 | |
| H68 | 使用者用 Remote Control 時看不到提案卡，問題寫在訊息最後一句。 | 環境事實。 |
| H75 | 互動式命令請使用者在終端機分頁輸入。使用者跑 wizard 時，主控不主動讀終端機。 | `environment.md` 只寫 ngrok 這一例。 |
| H171 | 子代理寫檔被內容過濾中止時，請它分段寫，只引關鍵句。 | 環境事實。 |
| `skill-authoring-anthropic-spec` | 寫或改 skill 時照 Anthropic 的三份規範。 | `skill-map.json` 把寫 skill 交給 `writing-for-agents`，沒有提這三份規範。 |
| H122 | CI 提示詞的規則寫成不會讀反的句子，附正例與反例。 | |

## 已過時：88 條

使用者說「作廢」時，這張表整批作廢。

### 工作規則簿（20 條）

| 條目 | 內容 | 取代它的決定 | #599 |
| -- | -- | -- | -- |
| W-015 | 一個工作開一個對話。 | #698 第 11 條，取代 #652 規則二。`workflow.md`「規格與實作的對話」：同一個對話用 `implement-spec` 派工人。 | 是 |
| W-016 | 子對話都用 Sonnet 高。 | #652、#691。`workflow.md`「模型的分工」：稽核用 Opus。分工表沒有規定思考深度。 | |
| W-026 | 新主控移出前任底下、封存前任、拉子對話。 | #608 第 4、5 點：主控不靠交接延續，換對話照判斷樹。`workflow.md`「規格與實作的對話」：使用者開新對話。封存已完成的對話見 G9。 | 是 |
| W-028 | 準備交接，開新對話，由 Fable 高當主控。 | #608 第 5 點。#691：主控用 Fable 或 Opus。 | 是 |
| W-029 | 告一段落後用 handoff，由主控開子對話。 | #608 第 5 點、#698 第 9 條：handoff 只用在四種情況。 | 是 |
| W-034 | 訪談後走 `/to-tickets`。 | #573。README「流程第一步卡」第 6、8、10 題：定案後先 `to-spec`。 | |
| W-055 | 不確定的設計用架構圖給使用者看。 | #624。`workflow.md`「畫圖的流程」：選項先用對話裡的表，使用者要看圖才畫。 | 是 |
| W-056 | 調研完成後用圖說明。 | #624，同上。 | 是 |
| W-057 | 說明時不做成品，用 skill 畫圖並在對話中做介面。 | #624，同上。 | 是 |
| W-058 | 不給一堆文字，用 demo 或圖說明。 | #624。`workflow.md`「畫圖的流程」「提問的用語」。 | 是 |
| W-073 | Agent skills 區段放 `CLAUDE.md`。 | commit `2f39b875`「移除 CLAUDE.md，專案指引以 AGENTS.md 為準」。`AGENTS.md`「Agent skills」。 | |
| W-074 | issue 追蹤選 Linear。 | `AGENTS.md`「Issue tracker」：2026-12-01 起用 GitHub Issues。 | |
| W-075 | 此 repo 對應已建好的 Linear team。 | 同上。 | |
| W-080 | 必須調用 Product Management、Deep research、Productivity 的 skill。 | #298。`AGENTS.md`「Skill 對照表」：對照表是選 skill 的唯一來源。對照表有 `product-brainstorming` 與 `deep-research`，沒有 Productivity。 | |
| W-088 | 不用開 PR，直接合併。 | #680（S2-04）：成果只能從合併 PR 併入 `dev`。#453。 | |
| W-100 | 調研查到的就做進去，使用者無法回答的決定由主控處理。 | #698 第 5、7、8 條。`workflow.md`「分工」：需求的決定由使用者回答，技術的確認由主控決定。 | 是 |
| W-101 | 設計有調研與法律支撐時，先照主控的設計。 | #698 第 5 條。README「檢查表」S1-03：定案要有使用者的回覆。 | 是 |
| W-104 | 主控額度提高到 40 萬。 | #605「兩項設定」定 15 萬，#658 的 R-06 改成 30 萬。`workflow.md`「規格與實作的對話」。 | 是 |
| W-106 | 前十三任的定案由主控找出來。 | #607 第 1、7 點：定案簿停用，補差異另立地圖 #610。 | 是 |
| W-109 | 設計一個 100% 不會掉資訊的方式。 | #605「出錯」的定義與「不出錯」的意思。#600：沒有人做到 100%。 | 是 |

### 舊記憶檔（10 條）

| 條目 | 內容 | 取代它的決定 | #599 |
| -- | -- | -- | -- |
| `dispatch-session-or-subagent` | 一工作一對話，用 `start_session`。 | #698 第 11 條。`workflow.md`「規格與實作的對話」。「派工只給輸入」已在 `AGENTS.md`「Skill 對照表」。 | 是 |
| `controller-handoff-line-400k` | 主控 40 萬交接。 | #605「兩項設定」、#658 的 R-06（30 萬）。 | 是 |
| `handoff-detach-and-archive-predecessor` | 新主控移到頂層、封存前任。 | #608 第 4、5 點。封存已完成的對話見 G9。 | 是 |
| `phase1-dispatch-rules-v2` | 最多 2 到 3 個子對話、單一主幹 `integration/line-c`、看門狗。 | `implementing.md`「重命令」的記憶體排程。README 的 S2-04（#680）：成果經合併 PR 併入 `dev`。小步 commit 與不用互動式瀏覽器已在 `implementing.md`。 | |
| `phase1-dispatch-rules-v3` | 功能線 3 個名額、一張票分資料段與畫面段、主控 40 萬。 | #658 的 R-06。#698 第 7、11 條。驗證在 CI 已在 README「合併前的 CI 檢查」。「不付費加額度」見 G10 的 H184。 | 是 |
| `productivity-plugin-paused` | 不建議 productivity 外掛，任務追蹤用 Linear。 | `AGENTS.md`「Issue tracker」與「Skill 對照表」。 | |
| `explain-with-demo-or-diagram` | 說明用 `diagram-design` 的圖或對話內的介面。 | #624。`workflow.md`「畫圖的流程」。 | 是 |
| `follow-recommendations-by-default` | 子對話附建議的問題，主對話照建議回答。文件分支直接併 `main`。 | #698 第 5、7 條。README 的 S2-04 與 #453。付費、刪資料、對外發佈先問見 C1。 | 是 |
| `phase1-backoffice-scope` | 派工前對照範圍，進度的分母用範圍。 | #574：派工必須掛在地圖或規格下。#604：進度依階段與狀態。產品的部分屬 #610 與產品地圖（ADR-0102 等）。 | |
| `focus-system-development` | 進度只算系統開發。Phase 1 完成是 24 條 P0。 | #604。`pm-dashboard.md`「Sheets 的分頁」：Done 是工作票全部完成並併入 `dev`。 | |

### 交接文件（58 條）

| 條目 | 內容 | 取代它的決定 | #599 |
| -- | -- | -- | -- |
| H10 | context 25 萬就交接。 | #605、#658 的 R-06（30 萬）。 | 是 |
| H11 | 使用者說「啟動第 N 任」之後才啟動下一任。 | #698 第 11 條：使用者開新對話貼上指令。 | 是 |
| H12 | 接任後移到頂層，再封存前任。 | #608 第 4、5 點。 | 是 |
| H14 | 向使用者報到要短。 | #608「和先前定案的關係」：主控不再靠交接延續。 | 是 |
| H25 | 收票用 `land.sh`。 | #608 第 2 點：共用筆記停用，`land.sh` 不在 repo。README「合併前的 CI 檢查」。 | |
| H28 | 試算表的「在途」搬「已結束」。 | #608 第 2 點。`pm-dashboard.md`「已停用的分頁」。寫入前讀 revision 已在「更新步驟」第 2 到 4 步。 | 是 |
| H32 | 只有上層主控在斷點推 demo。 | #604。`proof-registry.md`「產品 demo」列。README 的 S2-03。 | 是 |
| H33 | 主控用 Fable、effort high，子代理用 Sonnet。 | #691、#652。`workflow.md`「模型的分工」。 | |
| H34 | 交接文件只寫別處沒有的事。 | #608 第 2、5 點。 | 是 |
| H36 | 提問用圖或對話內介面，不貼長表格。 | #624。`workflow.md`「畫圖的流程」最後一條。 | 是 |
| H41 | 申報流程位置時，由使用者自己啟動 skill。 | #698 第 6 條。 | 是 |
| H43 | 不改 mattpocock-skills 外掛。 | #698 第 4 條：只改旗標那一行。README「旗標與重套指令」。「不重新啟用 superpowers」規則檔沒有。 | 是 |
| H45 | 說明用圖，不做發佈頁面，一次最多三張。 | #624。 | 是 |
| H49 | 決定只認原話帳本與定案簿。 | #607 第 1 點、#608 第 1 點。 | 是 |
| H52 | 使用者看不懂時，先問卡在哪一張圖。 | #698 第 10 條。`workflow.md`「看不懂與釐清」。 | 是 |
| H57 | 派工前在協作檔加列，通知上層主控。 | #608 第 2、3 點。 | 是 |
| H59 | 畫面票截改前改後的圖傳給使用者。 | #604。`proof-registry.md`「規則」：新增證明要使用者說好。 | 是 |
| H67 | 等使用者決定的事不開票，每次回報都帶著。 | #608 第 3 點：答應的事當下開票或寫進地圖。 | 是 |
| H69 | 進度圖解頁更新同一份成品。 | #604：專案進度沿用試算表與儀表板。 | 是 |
| H70 | 回報進度用每種情境一條骨幹。 | #604。`pm-dashboard.md`：目標與功能兩層。 | 是 |
| H78 | 別線的通知只回一兩句。 | #608。 | 是 |
| H79 | 不傳報到訊息給前任。 | #608。 | 是 |
| H80 | 接任後把新的主控 id 告訴別線。 | #608。 | 是 |
| H81 | 不答應別的對話放寬名額。 | #608。 | 是 |
| H82 | 一批票收完才交接。 | #608 第 4 點、#658 的 R-06。 | 是 |
| H83 | 長訪談一結束就交接。 | #608 第 4 點：決策票做完照判斷樹清空。 | 是 |
| H84 | 交接時寫明 demo 在哪個 commit。 | #608 第 2 點。`proof-registry.md`「產品 demo」列。 | 是 |
| H90 | 派工單要求回報檔，沒有時以 git diff 為準。 | #608 第 2 點。README「完成檢查表的內容」：報告寫產出物，依紀錄判斷。 | 是 |
| H93 | Spec 審閱的結果寫進報告檔。 | #608 第 2 點。 | 是 |
| H97 | 定案寫成 `reports/<票號>-decision.md`。 | #608 第 1、3 點：決定寫進票與決策紀錄。 | 是 |
| H100 | 看板只在階段完成時記錄。 | #608 第 2 點。 | 是 |
| H101 | 手冊票一輪：寫手、兩軸審閱、定案、修正、複查開 PR。 | #698 第 6 條。`workflow.md`「分工」。 | 是 |
| H104 | 回報檔存在而且有 commit 才算交回。 | #454。README「完成檢查表的內容」的 `implement`。 | |
| H109 | 文件票由主控審閱代替 `code-review`。 | #454（2026-12-03）。README「完成檢查表的內容」：`implement` 必須呼叫過 `code-review`。 | |
| H110 | 派工單拆成共用規則與單票檔。 | #302 的派工範本。`implementing.md`。#608 第 2 點。 | |
| H113 | 派出後記在看板。 | #608 第 3 點：票的負責人就是誰在做。 | 是 |
| H114 | 叫不到別的對話底下的子代理時，請那一任轉達。 | #608。 | 是 |
| H117 | 派工單開頭寫「主控已定的決定」。 | #658 的 S2-05（#681）：規格與票必須標出依據的決定。 | |
| H119 | 寫派工單前先派調研，結果存成 facts 檔。 | #574、#629：調研掛在地圖或規格下，報告放 `docs/research/`。 | |
| H120 | 資料段與畫面段的接點寫死在兩邊。 | #698 第 7 條：拆法與阻擋關係由主控用 `to-tickets` 定。 | 是 |
| H121 | 驗收條件超過 10 條的票拆兩段。 | #698 第 7 條。 | 是 |
| H124 | 會改其他線介面的決定要問。 | #608。#698 第 7 條：技術的選擇列在證明裡。 | 是 |
| H125 | 派工單寫明回報開頭的項目。 | #302 的派工範本。README「完成檢查表的內容」。 | |
| H126 | 畫面段自己更新截圖基準。 | `implementing.md`「E2E 安全網」：2026-11-28 起暫停。 | |
| H129 | 接任後查前任的背景指令，重跑 `land.sh`。 | #608。 | 是 |
| H133 | 三張以上的票用整合批次收。 | #698 第 11 條。README「步驟查證表」的 `implement-spec`。 | 是 |
| H142 | 純加法的衝突由主控直接解。 | #303（2026-12-02）：主控自己改程式碼時擋下。README「已實作的檢查程式」。 | |
| H145 | 票不重拆，分資料段與畫面段。 | #698 第 7 條。`AGENTS.md`「Issue tracker」：新票開在 GitHub。 | 是 |
| H146 | 畫面只有幾處的票，併成一段做。 | #698 第 7 條。 | 是 |
| H153 | 每併入 3 到 4 張動到資料庫的票，跑一次真實 PostgreSQL 測試。 | `implementing.md`「真實 PostgreSQL 測試」：CI 每次都跑（MIL-228）。 | |
| H154 | 驗證期間子代理不得繼續改。 | 同上，加上 README「合併前的 CI 檢查」。 | |
| H156 | 每併入 3 到 4 張有畫面的票，做一次畫面驗收。 | #604。`proof-registry.md`「產品 demo」列。 | 是 |
| H157 | 動到共用畫面前通知另一條線。 | #608。 | 是 |
| H163 | 發佈到 Linear 的文字每句 40 字以內，先跑 ste-lint。 | `AGENTS.md`「Issue tracker」。#620 第 3 題相關。 | |
| H166 | 主流程的票排前面，等待時寫下一批派工單。 | #698 第 11 條：`implement-spec` 依阻擋關係派工。 | 是 |
| H168 | 每做完一件事就在看板記一則。 | #608 第 2 點。 | 是 |
| H175 | 進度只放 Linear。 | `AGENTS.md`「Issue tracker」。#604。 | |
| H181 | 筆記與腳本放共用筆記。 | #608 第 2 點。 | 是 |

## 已有：125 條

### 工作規則簿（45 條）

| 條目 | 內容 | 依據 |
| -- | -- | -- |
| W-001 | 所有文字用繁體中文。 | `AGENTS.md`「語言」 |
| W-007 | 租賃詞放術語表。 | `AGENTS.md`「需求文字的用詞」。字典的部分在 repo 外。 |
| W-008 | Spec 用詞精準統一。 | `AGENTS.md`「需求文字的用詞」。「用 STE 當標準」只在全域設定。 |
| W-013 | 使用者只對主控說話，主控把工作派下去。 | README「詞彙」的主控。`workflow.md`「模型的分工」。 |
| W-014 | 主控自行確認與派工。 | `workflow.md`「分工」 |
| W-017 | 調研用 Sonnet，稽核用 Opus。 | `workflow.md`「模型的分工」 |
| W-027 | 對話太長時要換。 | `workflow.md`「規格與實作的對話」。README「檢查表」的 R-06。「交接」改成「開新對話」，見 #608 第 5 點。#599 |
| W-030 | 完整照 Matt 的流程。 | `workflow.md` 開頭與「分工」。README「流程第一步卡」。Linear 的部分見 W-074。#599 |
| W-031 | 每次都用對應的 skill。 | README「規則」。`AGENTS.md`「Skill 對照表」。 |
| W-032 | 拆法與交接由主控決定。 | `workflow.md`「分工」與「使用者得下的指令」第 4 點。#599 |
| W-033 | Matt 的 skill 直接做。 | `workflow.md`「使用者得下的指令」。#599 |
| W-035 | Matt 的檔用原版。 | `AGENTS.md`「Issue tracker」 |
| W-036 | 不用 Bash 繞過閘門改術語表、ADR 與畫面檔。 | README「對照表的欄位」的 `protectedFiles`，「已實作的檢查程式」的 `protected-gate.mjs` 與 `ci-protected-check.mjs`。 |
| W-037 | 技術細節由主控決定，該走的流程都做到。 | `workflow.md`「分工」。`AGENTS.md`「Skill 對照表」的 `enforce`。#599 |
| W-038 | 使用者只看結果，需要時才介入。 | `workflow.md`「分工」：只在兩種情況停下。#599 |
| W-039 | UX 調研後告訴成果，不要使用者選。 | `backoffice-ui` 的 SKILL.md「三條最優先的規則」第 2 條。 |
| W-040 | 看每項內容處於 Matt 流程的哪個階段。 | `pm-dashboard.md`「Sheets 的分頁」的「規格的進度」。`proof-registry.md` 第一列。 |
| W-041 | 用 PM 與 BA 的高度回報完成狀況。 | `proof-registry.md` 第一列。`pm-dashboard.md`。`workflow.md`「回報的方式」。#599 |
| W-042 | 目標與功能兩層，用商業目的描述。 | `pm-dashboard.md`「Sheets 的分頁」。#599 |
| W-043 | 階段與狀態是兩個維度。 | 同上。#599 |
| W-044 | 狀態用 Backlog、To do 等。 | 同上。#599 |
| W-045 | 交接細節不放儀表板。 | `pm-dashboard.md`「Sheets 的分頁」與「已停用的分頁」。#599 |
| W-046 | 不要進度不同步。 | `proof-registry.md`「規則」。README「檢查表」的 S1-06、S2-01。#599 |
| W-047 | 錯誤不該由使用者發現。 | `workflow.md`「出錯之後怎麼記出錯紀錄」「決定查核怎麼做」。#599 |
| W-048 | 商模與系統架構用 ELI5 說明。 | `skill-map.json` 的 `eli5` 判準。README「選 skill 的判準」。 |
| W-054 | 使用者不是開發者。 | `workflow.md`「回報的方式」 |
| W-060 | 圖形與形式由主控決定。 | `manual-diagrams.md`「開始前」：略過向使用者確認圖型。 |
| W-061 | 用圖說明時不寫圖的文字版。 | `manual-diagrams.md`「專案規則」的「圖的文字版」與「補充說明」。 |
| W-062 | 成品或解釋用到圖都用 `diagram-design`。 | README「選 skill 的判準」「檢查點與階段標記」。 |
| W-063 | `eli5` 與 `diagram-design` 互補。 | 同上。 |
| W-064 | 集中定案的圖，有更新就換新。 | `AGENTS.md`「設計圖冊」。`proof-registry.md` 第二列。#599 |
| W-072 | 保留五個預設的分流標籤。 | `AGENTS.md`「Triage labels」。`triage-labels.md`。 |
| W-077 | 查點點簽 API 用 MCP。 | `AGENTS.md`「DottedSign API 文件」 |
| W-078 | local 只留一個 port，配合點點簽串接。 | `environment.md`「點點簽 webhook 的本機通道」：dev server 必須跑在 port 3000。當次的清理是一次性。 |
| W-081 | 該用 skill 的都要用。 | README「規則」 |
| W-082 | 實作時用 UI/UX skill。 | `AGENTS.md`「UI/UX skills」 |
| W-083 | 用 `impeccable` 稽核 UI/UX。 | `AGENTS.md`「UI/UX skills」。`backoffice-ui` 的「流程」第 5、9 步。 |
| W-084 | `AGENTS.md` 和 skill 分開，拿掉舊寫法。 | `AGENTS.md`「UI/UX skills」：每一類問題只有一個來源。 |
| W-089 | 測試過的程式碼直接併。 | README「合併前的 CI 檢查」。#620 第 4 題相關。 |
| W-090 | 由主控合併 PR。 | README「合併前的 CI 檢查」。`workflow.md`「分工」。 |
| W-095 | 不做 Playwright E2E。 | `implementing.md`「E2E 安全網」 |
| W-099 | 使用者是產品經理，技術決策由主控解決。 | `workflow.md`「分工」「回報的方式」。#599 |
| W-102 | 設計以資產管理系統的角度判斷。 | 決策紀錄 ADR-0092。它不在規則檔。 |
| W-107 | 錯誤寫成檢查。 | `workflow.md`「出錯之後怎麼記出錯紀錄」。`error-log.md`。README「新檢查的共用做法」。#599 |
| W-108 | 不只仰賴交接、skill 與記憶檔。 | `workflow.md`「舊票與舊對話紀錄的讀法」。README「規則」與「詞彙」的來源。#599 |

### 舊記憶檔（17 條）

| 條目 | 依據 | 備註 |
| -- | -- | -- |
| `delegation-sonnet-research-opus-audit` | `workflow.md`「模型的分工」 | 主控用 Fable 已改成 Fable 或 Opus（#691）。「主控只讀摘要」規則檔沒有。 |
| `implementation-sessions-use-sonnet` | `workflow.md`「模型的分工」 | |
| `main-session-controls-subsessions` | README「規則」的工人。`dispatch-template.md`。`AGENTS.md`「UI/UX skills」。 | `ui-ux-pro-max` 現在只用來選圖表類型。 |
| `merge-verified-branches-directly` | README「合併前的 CI 檢查」與 S2-04 | 整合分支已不用。三類先問見 C1。 |
| `mattpocock-skills-flow` | `workflow.md`「分工」「使用者得下的指令」。README「流程第一步卡」。 | Linear 的部分已過時。 |
| `matt-config-files-stay-original` | `AGENTS.md`「Issue tracker」 | 本機資料夾停在 `dev` 見 G9 的 H7。 |
| `agents-md-replaces-claude-md` | commit `2f39b875`。README「對照表的欄位」：`AGENTS.md` 是受保護檔案。 | |
| `language-traditional-chinese` | `AGENTS.md`「語言」 | |
| `progress-report-prd-perspective` | `workflow.md`「回報的方式」。`proof-registry.md` 第一列。 | 金流的產品部分不在這張票。 |
| `pm-dashboard-reporting` | `pm-dashboard.md`。`proof-registry.md`。 | 「試算表主要給主控交接」與兩個分頁已停用（#608）。#599 |
| `user-role-product-manager` | `workflow.md`「分工」「回報的方式」 | #599 |
| `backoffice-ui-single-source` | `AGENTS.md`「UI/UX skills」。`backoffice-ui` 第 2 條。 | |
| `ux-decide-by-guidelines` | `backoffice-ui` 第 2 條。`workflow.md`「分工」。 | 「只有幾類才問他」見 C1。 |
| `design-atlas-single-source` | `AGENTS.md`「設計圖冊」。`proof-registry.md` 第二列。 | 來源檔已搬到 `docs/design-atlas/`（#607）。#599 |
| `diagram-design-all-diagrams` | README「選 skill 的判準」。`skill-map.json` 的判準。 | |
| `decision-register-single-source` | `workflow.md`「舊票與舊對話紀錄的讀法」。README「詞彙」的來源。 | #599 |
| `no-playwright-e2e-until-stable` | `implementing.md`「E2E 安全網」 | |

### 交接文件（63 條）

| 條目 | 內容 | 依據 |
| -- | -- | -- |
| H1 | 派工用子代理，Sonnet，改檔的用 worktree。 | `workflow.md`「模型的分工」「規格與實作的對話」 |
| H2 | 派工單開頭寫 skill、SKILL.md、票號。 | `dispatch-template.md`。`AGENTS.md`「Skill 對照表」。 |
| H4 | 主控只決定、派工、檢查、回報。 | `workflow.md`「模型的分工」。README 的產出物閘門擋下主控改程式碼。審閱改用 Opus（#652）。 |
| H9 | repo 公開，不放金鑰與個資。（部分） | `AGENTS.md`「Issue tracker」只寫 issue 的內文與留言。commit、PR 與本機路徑沒有寫。 |
| H15 | 每一步走 Matt 的流程，先讀 SKILL.md。 | README「規則」 |
| H16 | 各步驟用的 skill。 | `workflow.md`「分工」。README「流程第一步卡」。 |
| H17 | 改畫面的票載入 `impeccable` 與 `backoffice-ui`。 | `AGENTS.md`「UI/UX skills」 |
| H18 | 新需求從地圖或 `grill-with-docs` 開始，再 `to-spec`。 | README「流程第一步卡」 |
| H21 | 審閱平行派兩個只讀子代理。 | `code-review` 的 SKILL.md，照 README「規則」照全文做。`workflow.md`「模型的分工」：程式審查的子代理用 Opus。 |
| H27 | 不用互動式瀏覽器。（部分） | `implementing.md`「冒煙」。只寫工人的冒煙，沒寫主控。 |
| H29 | 技術與版面由主控定案。 | `workflow.md`「分工」。`backoffice-ui` 第 2 條。#599 |
| H30 | 別的對話轉述的決定，要在票上核對。 | `workflow.md`「舊票與舊對話紀錄的讀法」。#608 第 1 點。#599 |
| H31 | 以 GitHub 的狀態為準。 | README「規則」 |
| H35 | 使用者只對主控提需求。 | README「詞彙」的主控 |
| H37 | 合併前 CI 全過，工人要有測試紀錄並開 PR。 | README「合併前的 CI 檢查」「完成檢查表的內容」 |
| H38 | 主控驗收時看「靠主控看」的步驟。 | README「步驟查證表」 |
| H39 | 調研、原型、規格掛在地圖或規格下。立地圖前載入 grilling。 | README「派工的前置檢查」「建地圖 issue 的前置檢查」 |
| H40 | 包裝文字改版後更新 `skip-flow.mjs`。 | README「緊急出口」 |
| H42 | 規劃完直接做，機制能用才通知使用者。 | `workflow.md`「分工」。#599 |
| H44 | 影響所有對話的設定，出錯時必須放行。 | README「打開與關閉」「出錯時放行」 |
| H46 | 使用者回覆前不算定案。 | README「檢查表」的 S1-03 |
| H48 | 設計與定案不符時寫成檢查。 | `workflow.md`「出錯之後怎麼記出錯紀錄」「決定查核怎麼做」。#599 |
| H50 | 設計前先讀設計圖冊。 | `AGENTS.md`「設計圖冊」 |
| H51 | 類別寫法律時起點必須是完整流程。 | `dispatch-template.md` |
| H53 | 收 PR 前確認檢查都通過。（部分） | README「合併前的 CI 檢查」。核對檔案範圍與 Closes 沒有寫。 |
| H54 | Standards 的 prompt 貼 smell baseline 全文。 | `code-review` 的 SKILL.md，照 README「規則」照全文做。 |
| H55 | Skill 工具叫不到時讀 SKILL.md。 | README「旗標與重套指令」 |
| H56 | 只在要定案版面時讀 `backoffice-ui`。 | 原文在「建議載入的 skill」一節，對象是主控。`backoffice-ui` 第 2 條：主控依 skill 定案。和 `AGENTS.md` 對實作者的規定不衝突。 |
| H60 | 合約與法律用詞不改，法律效果的說明不只放 Tooltip。（部分） | `backoffice-ui`「三條最優先的規則」第 3 條與說明文字一節。PDF 與個資告知沒有寫。 |
| H62 | 分支從最新的 `origin/dev` 開。（部分） | `implementing.md`「開工」。「skill 裡不寫票號與日期」沒有寫。 |
| H63 | 外觀的句子不放 `backoffice-ui`。 | `AGENTS.md`「UI/UX skills」的唯一來源表 |
| H64 | 機械式的違規做成規則或守門測試。 | `workflow.md`「出錯之後怎麼記出錯紀錄」。`backoffice-ui`「流程」第 7 步。#599 |
| H66 | 進度用模組與功能的角度回報。 | `workflow.md`「回報的方式」「回報的規則」 |
| H73 | 建議用詞前先查術語表。（部分） | `AGENTS.md`「需求文字的用詞」。「查法規原文」屬 G4。 |
| H74 | 給使用者操作的東西用白話，附後果。 | `workflow.md`「提問的用語」 |
| H76 | 主控不讀、不寫 API 金鑰。 | `pr-review.md`「金鑰」。`environment.md`「demo」。 |
| H95 | 有圖的票 commit 前載入 `diagram-design`。 | README「檢查點與階段標記」 |
| H96 | `origin/dev` 較新時先 merge。 | `implementing.md`「回報前」第 1 步 |
| H98 | 開 PR 前載入 `pr`。 | README「檢查點與階段標記」 |
| H103 | 被 hook 擋下時先看訊息。 | README「被擋下時怎麼處理」 |
| H111 | 稽核派 Opus。 | `workflow.md`「模型的分工」 |
| H112 | 從 `origin/dev` 開分支，回報前併入，不留背景工作。 | `implementing.md`「開工」「重命令」「回報前」 |
| H123 | 子代理能決定的自己決定，必須問的寫在回報。 | README「規則」的工人。`dispatch-template.md`。 |
| H131 | 合併前等 CI。（部分） | README「合併前的 CI 檢查」。update-branch 與「合併後的 tree 等於通過的 head」沒有寫。 |
| H136 | 安全相關的票，主控自己讀 migration。 | `pr-review.md`「主控怎麼讀留言」 |
| H137 | 新 route 必須呼叫 `authorize()`。 | `implementing.md`「新增東西時的登記位置」 |
| H139 | 合併前讀完自動審查的退回項。 | `pr-review.md`「主控怎麼讀留言」 |
| H141 | 通過檢查的分支直接合併。 | README「合併前的 CI 檢查」與 S2-04（只能經合併 PR） |
| H143 | CI 審查沒跑時改派子代理審查。 | `pr-review.md`「額度用完、金鑰失效或其他錯誤」。模型照 `workflow.md` 是 Opus，不是 Sonnet。 |
| H148 | 子代理不得推主幹。（部分） | README 的 S2-04 只管 `dev`。`demo` 與 `main` 沒有寫。 |
| H151 | 驗證含真實 PostgreSQL，上 demo 前等 check。 | `implementing.md`「真實 PostgreSQL 測試」。README 的 S2-03。 |
| H152 | 子代理不用 Docker、不跑 `*.pg.test.ts`。 | `implementing.md`「真實 PostgreSQL 測試」 |
| H155 | 不是自己啟動的共用容器不停。 | `environment.md`「停共用的 PostgreSQL 容器之前」 |
| H160 | issue tracker 用 GitHub Issues。 | `AGENTS.md`「Issue tracker」。#614 留言把它列為「已被取代」，它其實是現行的規則。 |
| H164 | 查 migration 與 ADR 的空號。（部分） | `implementing.md`「新增東西時的登記位置」：用派工單指定的編號區段。 |
| H167 | 不寫也不跑 Playwright E2E。 | `implementing.md`「E2E 安全網」 |
| H170 | 偶發的問題先重現再修。 | README「流程第一步卡」第 2 題：`diagnosing-bugs`。 |
| H172 | `to-spec` 與 `to-tickets` 由主控直接做。 | `workflow.md`「分工」 |
| H174 | triage 留言的格式與 `.out-of-scope/`。 | `triage` 的 SKILL.md，照 README「規則」照全文做。 |
| H177 | 小步 commit，完整測試回報前跑一次。 | `implementing.md`「重命令」「commit 前」 |
| H178 | 重命令經 `heavy.sh`。 | `implementing.md`「重命令」 |
| H179 | 卡住超過 10 分鐘就放棄。 | `implementing.md`「回報前」第 4 步 |
| H182 | commit 前查被 `.gitignore` 排除的檔。 | `implementing.md`「commit 前」 |

## 交接文件內的矛盾怎麼解

#614 的留言列了 8 處交接文件內的矛盾。下表寫出現在以哪一邊為準。

| 矛盾 | 現在 |
| -- | -- |
| 額度門檻 80%、85%、90% | 沒有規則。列在 G10 的 H24。 |
| 交接線 25 萬與 40 萬 | 30 萬（#658 的 R-06）。 |
| 退修續用原子代理，或派新的小子代理 | 只有改圖有規則（`workflow.md`「兩個省花費的做法」）。一般的退修列在 G11 的 H20。 |
| 審閱回報只讀訊息，或寫進報告檔 | 報告檔已過時（#608）。只讀訊息列在 G11 的 H92。 |
| 拆票先給使用者看，或主控定 | 主控定（#698 第 7 條）。 |
| 讀 migration 只看差異，或讀全文 | `pr-review.md` 只寫主控自己讀 migration，沒有寫讀法。 |
| 標「待法務確認」，或有明文就不標 | 列在 G4，和 #620 第 1 題一起問。 |
| 派工用子對話，或背景子代理 | 同一個對話派子代理（#698 第 11 條）。 |

## 子代理沒有歸類的 11 行

#614 的留言另列 11 行，沒有算進 184 條。這份報告讀了原文，建議如下。

| 出處 | 內容 | 建議 |
| -- | -- | -- |
| `top-controller-handoff.md` 第 575、638 行 | 承租人前台的規劃等使用者說開始。 | 一次性。前台已納入 Phase 1（ADR-0102）。 |
| `top-controller-handoff.md` 第 789 行 | 子代理等 CI 時的通知不是回報。 | 環境事實，併入 G14。 |
| `top-controller-handoff.md` 第 910 行 | 由別的對話的訊息啟動的那一輪不能提案開新對話。 | 環境事實，併入 G14 的 H68。 |
| `top-controller-handoff.md` 第 1366 行 | 安裝 modern-web-guidance 外掛，CI 對照前端清單。 | 已有：`AGENTS.md`「UI/UX skills」。 |
| `top-controller-handoff.md` 第 1367 行 | 使用者不在時由主控繼續，不開新對話。 | 一次性。 |
| `skill-line-handoff.md` 第 12 行 | 合併指令被權限分類器擋下，取得同意後才通過。 | 併入 C1。 |
| `skill-line-handoff.md` 第 107 行 | 實驗分支只在本機，不得合併。 | 一次性。 |
| `asset-direction-handoff-v13.md` 第 26 行 | 定案簿的機制還沒接上 hook。 | 已過時：#607 第 1 點、#609。 |
| `asset-direction-handoff-v13.md` 第 79 行 | 完成檢查把 `prototype` 與 `diagram-design` 當成實作票。 | 環境事實。README 的 `diagram-design` 已有「沒有畫圖」的出口（#658）。 |
| `asset-direction-handoff-v13.md` 第 81 行 | 主控自己讀圖檔核對。 | 已過時：#609 的決定查核。 |

## 其他發現

1. #620 的五題有三題和這份報告重疊。
   - 第 3 題（STE 檢查）：W-010 在 G1，H163 已過時。
   - 第 4 題（誰 push）：#680 的 S2-04 規定成果只能經合併 PR 併入 `dev`，#453 規定 CI 全過才合併。這兩項已部分回答這一題。
   - 第 5 題（主控自己決定或問使用者）：#698 第 5、7、8 條已分開需求的決定與技術的確認。W-100 因此已過時。
2. #605 的「分工」有一句「主控每則回覆的第一行寫流程位置，並列出這一則用了哪些 skill」。`workflow.md` 沒有這一句。#698 取代 #605 的「分工」時，表格沒有逐條寫到它。它是否仍有效，查不到依據。
3. 39 個記憶檔有 4 個主要是產品的內容：`asset-centric-flow-decisions`、`phase1-backoffice-scope`、`front-site-direction`、`signing-checklist-and-statutory-names`。這份報告只比對它們的工作規則部分。
4. 已有但標「部分」的有 9 條：H9、H27、H53、H60、H62、H73、H131、H148、H164。缺的部分寫在各自的依據欄。要不要補，能和對應的「沒有」組一起問：H9、H148 併 G9，H27 併 G10，H53、H131 併 G12，H60 併 G3，H62、H164 併 G14，H73 併 G4。

## 需要使用者決定的事

1. 已過時的 88 條：整批作廢嗎？
2. C1：主控停下來找使用者的情況，要不要加上付費、刪除、對外發佈、改分支保護？
3. 「沒有」的 14 組：每一組要寫進 `AGENTS.md`，或作廢。G1（全域設定已有）與 G2（一次性）建議整批作廢。G3、G4、G7 建議分別和 #619 的手冊方針、#620 第 1 題、#620 第 2 題同一次對話問。

## 依據

- #614 的內文與 5 則留言（含 #637 的【定案】、第四類「已過時」的【定案】）。
- 地圖 #599 的內文與留言。#604、#605、#607、#608、#609、#622、#624、#698 的【定案】留言。#652、#691 的內文。#658 的內文與留言（R-06 改成 30 萬）。#610、#619、#620 的內文。
- 機制票的日期：#298、#302、#303、#453、#454、#573、#574、#629、#680。
- 規則檔：本文「對照的規則檔」一節列出的檔，版本是 `origin/dev` 的 `9b9f6916`。
- 決策紀錄：`docs/adr/` 的 ADR-0027、ADR-0028、ADR-0029、ADR-0031、ADR-0092、ADR-0094、ADR-0102。
- commit `2f39b875`（2026-11-07，移除 `CLAUDE.md`）。
- 共用筆記的 `decision-ledger/register-rules.jsonl` 與 `register-product.jsonl`。四份交接文件只重讀了「限制」一節列的行。
