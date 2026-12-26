<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# rent-poc 工作規則

本檔給所有 AI 代理與協作者讀，不限工具，也不限在哪一台電腦或雲端工作。

流程規則的正本是 [pm-core 工作流程](https://github.com/champagne5722/pm-core/blob/main/docs/workflow.md)。開工前先讀，本檔只列出每個變更要交什麼。

## 每個變更要交什麼

| 時間 | 交什麼 | 寫法 |
| --- | --- | --- |
| 開工前 | 規格：三個 P、系統現況衝擊表、風險分級與未知風險。高風險另附事前驗屍、前三大未知、外部對標；新動線再加可點擊雛形與案例推演 | [規格說明](docs/specs/README.md) |
| 進行中 | Issue 開頭的四行白板，隨進度更新 | Issue 範本 |
| 交付時 | PR 說明：規格連結、建置者、證據對照、缺口、結案紀錄 | PR 範本 |
| 合併前 | 另一個模型或另一個人對目前版本送出 PR 審查，寫明獨立盲審者與審查結論 | PR 範本 |
| 出錯時 | 錯誤紀錄加一列。同一類錯誤第二次發生時，另附測試或檢查程式 | [錯誤紀錄](docs/error-log.md) |
| 需要給決策者看時 | 網頁報告 | [報告說明](docs/reports/README.md) |

微調用字這類小修只交短驗收卡，寫在 PR 說明，見 PR 範本的「變更大小」。

每個新對話先讀白板與規格，用自己的話重述目標，決策者確認後才動手。確認過的方向沿用，不重複問。

## 語言

commit 訊息、issue 內容與文件一律用繁體中文。程式碼識別字與工具名稱維持英文。

需求文字的義務詞固定：義務用「必須」，禁止用「不得」，許可用「得」，建議用「建議」並附條件。「應」只用在合約條文。領域詞以 `GLOSSARY.md` 的定義欄為準，避開 `_Avoid_` 欄的詞。

## 東西放哪裡

| 要找什麼 | 位置 |
| --- | --- |
| 領域詞、決策紀錄 | `GLOSSARY.md`、`docs/adr/`。變更和決策紀錄矛盾時明確指出 |
| 產品的設計原則、法律題怎麼處理 | `docs/agents/practices.md` |
| 改畫面 | `docs/agents/ui.md`。後台與前台的規則不同，不得混用 |
| 可用性基準、自動檢查與缺口 | `docs/ui/usability-baseline.md`、`docs/agents/usability.md` |
| 實作環境、本機與 CI 的分工、測試、migration 編號 | `docs/agents/implementing.md` |
| 開發機、demo、點點簽 API 的事實 | `docs/agents/environment.md` |
| 部署 | `docs/deployment.md` |
| 開票與舊票 | `docs/agents/issues.md` |
| 操作手冊的文字與圖 | `docs/agents/manual-writing.md`、`docs/agents/manual-diagrams.md` |
| 第三方技能檔的核可 | `docs/agents/third-party-skills.md` |

使用者平常看的成品：

| 成品 | 在哪裡 | 怎麼更新 |
| --- | --- | --- |
| 進度儀表板 | Artifact「rent-poc 專案進度」，資料在「rent-poc 專案管理」試算表 | `docs/agents/pm-dashboard.md` |
| 設計圖冊 | Artifact「rent-poc 知識庫」的「設計圖冊」頁，正本在 `docs/design-atlas/README.md` | 新設計不得和定案的圖衝突 |
| 示範站 | Cloud Run 服務 `rent-poc-demo`，查網址的方法在 `docs/agents/environment.md` | `dev` 的檢查通過後自動部署 |

## 本專案的界線

- 不直推 `dev`。每個變更都開分支與 PR，檢查通過後才合併。`dev` 的檢查失敗時先修好再合併別的變更。
- 這個 repo 是公開的。不提交 `.scratch/` 暫存檔、密碼、金鑰、email、個資或本機使用者路徑。
- 不付費加額度，也不升級方案。知識庫是公開頁面，重新發佈前先取得使用者同意。
- 檢查未通過時照結果留言修正，不要關閉檢查。檢查設定在 `project.yaml`，改到它或把關流程檔時，要有決策者核准。
