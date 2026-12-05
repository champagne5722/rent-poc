# 完成必須交證明：成熟做法調研（#602）

調研日期：2026-12-05。讀者：產品經理，不寫程式，指揮 AI 代理做軟體開發。

## 結論

1. 最可靠的組合有四層：必要檢查擋住合併（PR 加 CI），證明由機器在做事當下產生（不由代理自述），證明由來源自動衍生（圖冊、儀表板不手改），代理完成前由程式擋下（Stop hook 加獨立審查）。
2. 「文件、圖、儀表板有沒有更新」能做成必要檢查。成熟做法有三種：重新產生後用 `git diff --exit-code` 比對、PR 規則機器人（Danger、Prow 的 release-note 標籤）、依日期欄位判斷過期（dbt source freshness、Vanta 的 cadence）。
3. 證明變多時，不要每種證明各寫一條規則。把「要交哪些證明」放進一份登記表，由一個總閘門檢查讀登記表。新增第四種證明只需要新增一筆登記資料、一個產生者、一個檢查指令。合規工具（Vanta）就是這樣管理證據清單。
4. 證明有兩種壞法。第一種是漏交（沒有證明）。第二種是過期（證明對不上現在的程式碼或資料）。漏交用「合併前必須有」擋，過期用「對照來源版本」與「排程檢查加期限」抓。
5. GitHub 的必要檢查有兩個陷阱，必須避開：被跳過的檢查算成功，被路徑過濾跳過的工作流程會卡在 Pending。解法是一個永遠會執行的總閘門工作。

## 總表

| 做法 | 證明是什麼 | 誰產生 | 什麼時候必須有 | 怎麼發現漏交或過期 | 來源 |
| -- | -- | -- | -- | -- | -- |
| 分支保護加必要檢查 | CI 檢查結果（成功、失敗） | CI 機器 | 合併前，且針對最新 commit | 檢查未通過就不能合併；跳過的檢查會被當成功，需要設計避開 | GitHub 文件 |
| PR 規則機器人（Danger、Prow release-note） | 變更說明、changelog 條目、標籤 | 機器人檢查，人填內容 | 開 PR 後到合併前 | 缺少時自動貼警告或加 `do-not-merge` 標籤 | danger.systems、kubernetes.dev |
| 完成的定義（Definition of Done） | 項目符合一份固定清單 | 團隊定義，檢查者核對 | 項目進入成品（Increment）前 | 沒達標的項目不能釋出，也不能在審查會議展示 | Scrum Guide |
| 可執行的驗收條件（測試即規格） | 測試通過紀錄 | 測試框架 | 每次 CI | 測試失敗即未完成 | Anthropic 工程文章 |
| 重新產生比對（圖、儀表板即程式碼） | 產生的檔案與已提交檔案一致 | CI 重新產生 | PR 階段 | `git diff --exit-code` 有差異就失敗 | Grafana、Structurizr |
| 證據包加持續合規（Vanta） | 自動測試結果加上傳文件 | 整合工具自動抓，或人上傳 | 依 cadence（每週到每年） | 文件過期顯示「Needs document」並判定失敗 | Vanta 說明 |
| 機器可讀的評估結果（NIST OSCAL） | 評估結果加觀察紀錄（可由機器產生） | 評估工具或人 | 每個評估週期 | 每次結果是一份時間快照，可比對 | NIST OSCAL |
| 軟體供應鏈證明（SLSA、in-toto、GitHub attestation） | 簽署的 provenance（誰、何時、怎麼建出此成品） | 建置平台，不是人 | 發佈與部署前 | 驗證者比對期望值，對不上就拒絕 | slsa.dev、in-toto、GitHub |
| 資料新鮮度檢查（dbt source freshness） | 資料最後載入時間 | 資料管線 | 依 SLA | 超過門檻，步驟失敗並寄信 | dbt 文件 |
| 代理自帶證據（Codex、Cursor、Devin、Copilot） | 終端機紀錄、測試輸出、截圖、錄影、工作階段紀錄 | 代理在做事時產生 | 開 PR 時 | 審查者看 PR 附件；缺附件由 hook 或檢查擋 | 各家官方文件 |
| 代理完成前的程式閘門（Claude Code Stop hook） | hook 的通過或阻擋結果 | 本機程式，不是代理 | 代理要結束回合時 | 阻擋時代理被送回繼續做 | Claude Code 文件 |
| 交接狀態放在系統（Anthropic harness、GitHub Issues） | 進度檔、功能清單、commit、Issue 狀態 | 代理寫入，系統保存 | 每個工作階段結束 | 新代理開工先讀進度檔與 git 紀錄 | Anthropic 工程文章、GitHub 文件 |

## 1. PR 與 CI 的模型

### 它怎麼做到「沒有證明就不能算完成」

分支保護規則要求變更只能經由 PR，必要檢查必須通過才能合併。

- 來源：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
- 原文：「all required status checks must pass before collaborators can merge changes into the protected branch」
- 原文：「collaborators can only push changes to a protected branch via a pull request」

規則集（rulesets）可以再要求「部署到指定環境成功」才能合併。
- 來源：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets
- 原文：「You can require that changes are successfully deployed to specific environments before a branch can be merged.」

### 兩個必須避開的陷阱

1. 被跳過的工作算成功。
   - 來源：https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/about-status-checks
   - 原文：「A job that is skipped will report its status as "Success".」
   - 影響：如果「圖有沒有更新」的檢查因條件被跳過，它會被當成通過。
2. 被路徑、分支或 commit 訊息過濾跳過的工作流程，檢查會停在 Pending，卡住合併。
   - 來源：https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks
   - 原文：「Avoid requiring workflows that can be skipped.」
   - 原文：「Use `always()` with `needs`」，讓依賴其他工作的檢查在前置工作失敗時仍會回報。
   - 另：必要檢查必須在最新 commit SHA 上通過，舊 commit 的結果不算。

結論：把所有證明檢查收進一個永遠執行的總閘門工作，由它在內部判斷哪些證明適用。

### 「文件、圖、儀表板有沒有更新」能不能做成必要檢查

能。已有人這樣做，做法分三類。

**A. 重新產生後比對。** 圖與儀表板由程式碼產生，CI 重新產生一次，與已提交的版本比對。
- 來源：https://grafana.com/docs/learning-hub/dashboards-as-code-git-sync/04-cicd-automation/02-github-actions-workflow/
- 原文：「On pull requests, fail if generated output differs from what the branch commits.」
- 指令：`git diff --exit-code -- dashboards`
- Structurizr 的 DSL 把模型與視圖分開（來源：https://docs.structurizr.com/as-code ，原文：「provides a clean separation between the model (content) and views (presentation)」）。我沒有找到 Structurizr 官方的「過期檢查」指令範例。比對做法來自 Grafana 的官方範例，套到 Structurizr 或其他圖工具是推論。
- 注意：產生結果可能因工具版本不同而有差異，CI 必須固定工具版本（此點來自搜尋摘要，未讀到原作者文件，列為線索）。

**B. PR 規則機器人。** 規則寫成程式，變更了某類檔案卻沒有改對應文件時，貼警告或阻擋。
- 來源：https://danger.systems/js/
- 原文：Danger「runs during your CI process, and gives teams the chance to automate common code review chores.」
- 官方範例：沒有修改 changelog 且 PR 未標記為 trivial 時，用 `warn` 顯示「Please add a changelog entry for your changes.」
- 注意：Danger 的 `warn` 不阻擋，`fail` 才阻擋。changelog 範例官方用 `warn`。要擋必須改成 `fail`。
- Kubernetes 的做法更嚴：PR 範本的 release-note 欄位留空，機器人自動加 `do-not-merge/release-note-label-needed` 標籤。
- 來源：https://www.kubernetes.dev/docs/guide/release-notes/
- 原文：「On the `kubernetes/kubernetes` repository, release notes are required for any pull request with user-visible changes.」
- 逃生口：`/release-note-none` 指令，或寫 NONE。這代表「明確宣告不需要」，不是「忘了」。這個設計值得借用。

**C. 依日期判斷過期。** 見第 5 節與第 3 節。

## 2. 完成的定義與驗收條件

### Scrum Guide

- 來源：https://scrumguides.org/scrum-guide.html
- 原文：「If a Product Backlog item does not meet the Definition of Done, it cannot be released or even presented at the Sprint Review.」
- 原文：「Work cannot be considered part of an Increment unless it meets the Definition of Done.」
- 證明是什麼：項目符合一份固定清單。誰產生：團隊定義清單。什麼時候必須有：項目進入 Increment 前。
- Scrum Guide 沒有說這份清單要怎麼用程式檢查。把清單變成程式檢查是下面兩個來源的做法。

### 寫成能由程式檢查的清單

Anthropic 的做法：初始化代理先寫一份 JSON 功能清單，後續代理只能改 `passes` 欄位。
- 來源：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- 原文：「It is unacceptable to remove or edit tests because this could lead to missing or buggy functionality.」
- 文章說選 JSON 是因為模型比較不會不當改寫 JSON，勝過 Markdown。
- 意義：清單本身要保護，代理不能自己刪條目讓清單變短。

Claude Code 官方最佳實務：「完成」要由可執行的檢查決定。
- 來源：https://code.claude.com/docs/en/best-practices.md
- 原文：「Claude stops when the work looks done. If it has nothing to run that tells it whether the work actually *is* done, "looks done" is all it has to go on.」
- 原文：「Whichever option you use, ask Claude for *evidence*: the command it ran and its output, or the screenshot.」
- 同頁表格把「完成時」的機制列為：測試、型別檢查、`Stop` hook、CI。

Devin 官方指南：
- 來源：https://docs.devin.ai/essential-guidelines/instructing-devin-effectively
- 原文：「Avoid assigning tasks without defining how you'll evaluate them.」

查不到：Gherkin 或 Cucumber 官方頁面（https://cucumber.io/docs/gherkin/）沒有「可執行規格」或「living documentation」的原文，所以本報告不引用它。

## 3. 證據包與稽核軌跡（合規領域）

### Vanta：證據清單怎麼管理

- 來源：https://help.vanta.com/en/articles/11345479-managing-documents
- 每份文件有 cadence（更新頻率），選項從 Never 到 Annually。原文：「This field helps Vanta notify you when it's time to reupload or review the document.」
- 過期判定：只剩過期檔案時，狀態是「Needs document」（Tests 頁顯示 Overdue），並算失敗。
- 刪除已連結的文件會讓測試失敗，直到上傳新版本。
- 設計重點：每項證據綁一個測試，測試綁一個期限。證據清單是資料，新增證據是新增一筆資料。
- 查不到：Vanta 如何排程年度政策審查，我沒有找到原文。

### NIST OSCAL

- 來源：https://pages.nist.gov/OSCAL/learn/concepts/layer/assessment/assessment-results
- 原文（搜尋摘要，來自 NIST 頁面）：觀察紀錄可以含人或機器產生的證據；每份結果是時間快照，證據放在 back matter 並以連結引用。
- NIST 2026 年 4 月簡報主張從時間點合規轉向資料驅動的持續保證：https://csrc.nist.gov/presentations/2026/continuous-assurance-with-oscal
- 我沒有逐段讀完這些頁面，引用以搜尋摘要為準。要引原文前需再讀。

### 醫療器材 DHF

- FDA 的 QMSR 已於 2026-02-02 生效，納入 ISO 13485。
- 來源：https://www.fda.gov/medical-devices/postmarket-requirements-devices/quality-management-system-regulation-qmsr
- 原文：「The rule is effective February 2, 2026, and is now titled Quality Management System Regulation (QMSR).」
- 該 FDA 頁面沒有出現「design history file」或「design and development file」。
- 查不到：21 CFR 820.30(j) 的舊 DHF 條文與 ISO 13485 7.3.10 的原文。eCFR 與 Federal Register 讀取時被導向阻擋頁。因此本報告不引用 DHF 條文原文。

### SOC 2 與 ISO 27001

- 查不到：SOC 2 Type 1 與 Type 2 的 AICPA 原文（已試兩個 AICPA 頁面，都沒有該段）。
- 查不到：ISO/IEC 27001 條款 7.5 的標準原文（iso.org 回 403，付費標準）。搜尋只得到二手整理，只能當線索：7.5 分為建立與更新、控制兩部分，涵蓋審查、核准、版本與保存。

## 4. 軟體供應鏈證明

核心想法：證明由建置平台在做事當下產生並簽署，驗證者事後比對，不靠人補。

SLSA provenance：
- 來源：https://slsa.dev/spec/v1.1/provenance
- 原文：provenance 是「the verifiable information about software artifacts describing where, when, and how something was produced.」
- 原文：「an attestation that a particular build platform produced a set of software artifacts.」
- 此頁已標示為舊版，現行版是 v1.2。

驗證端：
- 來源：https://slsa.dev/spec/v1.2/verifying-artifacts
- 原文：「the consumer uses client-side verification tooling to ensure that the artifact's provenance matches their expectations」
- 原文：「Any unrecognized externalParameters SHOULD cause verification to fail.」
- 查不到：該頁沒有直接寫「沒有 provenance 就必須拒絕」，所以不能說 SLSA 規格明文要求缺證明即失敗。

in-toto 證明格式：
- 來源：https://github.com/in-toto/attestation/blob/main/spec/README.md
- 原文：「An in-toto attestation is authenticated metadata about one or more software artifacts.」
- 結構：Envelope、Statement、Predicate。Statement 把證明綁到特定 subject。
- in-toto 的步驟模型：https://in-toto.io/docs/what-is-in-toto/ ，原文：「making it transparent to the user what steps were performed, by whom and in what order.」該頁沒有出現 layout、functionary 這些詞，所以不引用。

GitHub artifact attestations：
- 來源：https://docs.github.com/en/actions/concepts/security/artifact-attestations
- 原文：「cryptographically signed claims that establish your build's provenance」
- 由建置工作流程建立，內含工作流程連結、儲存庫、commit SHA、觸發事件。
- 消費端用 `gh attestation verify` 驗證。
- 該頁警告：證明不等於安全保證，你仍需自己定義並評估政策。

### 套到「代理做完一步就自動留下證明」

這是推論，不是這些來源的原文。對應關係如下。

- 建置平台對應 CI 或代理的執行環境。它必須是代理不能改寫的一方。
- Statement 的 subject 對應「這個 commit 或這個 Issue」。
- Predicate 對應「測試結果、截圖路徑、圖冊版本」。
- 驗證者對應總閘門，比對「這個 commit 的證明是否存在且是最新」。
- 要點是產生者與被證明者分開。代理自己寫「我測過了」不算證明。

## 5. 衍生而不是手動更新

### 圖

- 圖的來源是程式碼，輸出由 CI 重新產生，比對有差異就失敗（見第 1 節 A）。
- Structurizr 官方文件把「模型」與「視圖」分開，同一個模型可產生多張圖。
- 來源：https://docs.structurizr.com/as-code

### 儀表板與狀態頁

- Grafana 把儀表板存成程式碼，CI 重新產生並比對。
- 來源：https://grafana.com/docs/learning-hub/dashboards-as-code-git-sync/04-cicd-automation/02-github-actions-workflow/

### GitHub 專案看板

- 來源：https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations
- 原文：「When issues or pull requests in your project are closed, their status is set to Done」
- 原文：專案可以「automatically add items from a repository when they match a filter」
- 來源：https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
- 原文：「When you merge a linked pull request into the default branch of a repository, its linked issue is automatically closed.」
- 限制：PR 必須指向預設分支，否則關閉關鍵字無效。本專案預設分支與 `dev` 是否一致，必須先確認（見第 8 節）。

### 新鮮度檢查

- dbt 的 source freshness 是最接近的原作者做法。
- 來源：https://docs.getdbt.com/docs/deploy/source-freshness
- 原文：「if your source data is out of date — this step will "fail", and subsequent steps will not run.」
- 原文：「you should run your source freshness jobs with at least double the frequency of your lowest SLA.」
- 查不到：該頁沒有定義 `warn_after`、`error_after`、`loaded_at_field`，定義在 dbt 的 sources 頁，本報告沒有讀。

### 文件過期

- 查不到：GitLab 官方文件沒有「last reviewed」欄位的正式規範，只有提案（二手線索）。
- Mintlify 的提醒（二手，線索）：檔案最後修改時間可能被瑣碎修改刷新，所以不能證明內容正確。因此「過期」必須用明確的「審查日期」欄位，不用檔案修改時間。

### 排程執行

- 來源：https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- 原文：「Scheduled workflows will only run on the default branch.」
- 原文：「The shortest interval you can run scheduled workflows is once every 5 minutes.」
- 原文：「The `schedule` event can be delayed during periods of high loads of GitHub Actions workflow runs.」
- 意義：用排程抓過期是可行的，但排程不保證準時。

## 6. AI 代理領域的對應做法

| 廠商 | 代理交什麼 | 來源 |
| -- | -- | -- |
| OpenAI Codex | 終端機紀錄與測試輸出的引用；不確定或測試失敗時明說 | https://openai.com/index/introducing-codex/ |
| GitHub Copilot cloud agent | 工作階段紀錄；每個 commit 連到紀錄；要求者不能核准自己要求的 PR；工作流程需審查後才執行 | https://docs.github.com/en/copilot/concepts/agents/coding-agent/risks-and-mitigations |
| Cursor cloud agents | 影片、截圖、紀錄，附在 PR | https://cursor.com/changelog/02-24-26 |
| Devin | 開 PR 前自行測試；截圖（桌面與手機寬度）、錄影 | https://docs.devin.ai/essential-guidelines/instructing-devin-effectively |
| Anthropic Claude Code | 指令與輸出、截圖；獨立審查者；Stop hook | https://code.claude.com/docs/en/best-practices.md |

關鍵原文：

- Codex：「Codex provides verifiable evidence of its actions through citations of terminal logs and test outputs」
- Copilot：「Prevents the user who asked Copilot cloud agent to create a pull request from approving it.」
- Copilot：「Session logs and audit log events are available to administrators.」
- Copilot 文件另說：「Logs do not replace your own review and testing.」（來源：https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent）
- Cursor：「Cloud agents produce merge-ready PRs with artifacts (videos, screenshots, and logs)」
- Devin：「Take screenshots at desktop (1440px) and mobile (375px) widths.」是官方範例要求。
- Claude Code 獨立審查：審查者要沒看過程式碼怎麼寫成，限制只能讀不能改，由 Claude Code 強制，不是靠提示詞。原文：「That limit is enforced by Claude Code rather than requested in a prompt.」
- Claude Code 同頁：長時間無人看管的執行前，必須知道完成長什麼樣、能檢查自己的工作、只能動該動的東西，最後由人核准合併。

### 由程式擋下代理收工：Stop hook

- 來源：https://code.claude.com/docs/en/hooks-guide ，與 https://code.claude.com/docs/en/hooks.md
- 原文：Hooks 提供「deterministic control: certain actions always happen rather than relying on the LLM to choose to run them.」
- `Stop` hook 的 exit code 2「Prevents Claude from stopping, continues the conversation」，或回傳 `decision: "block"` 加 `reason`。
- 查不到：`stop_hook_active` 欄位與防無限迴圈的原文，我讀的頁面範圍沒有涵蓋。實作前必須讀 hooks 頁面的 Stop 一節。
- 意義：「做完要交的證明」可以變成一支檢查程式，沒交齊就不讓代理結束。這是本專案現有 skill-flow 機制的同一類做法。

### 自述與獨立驗證

- Anthropic 長時間代理文章：「Claude mostly did well at verifying features end-to-end once explicitly prompted to use browser automation tools.」
- 來源：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- 該文也說 Puppeteer 看不到瀏覽器原生的 alert 對話框，這是驗證的盲點。

## 7. 交接時不漏

Anthropic 的做法：狀態放在檔案與版本控制，不放在代理記憶。
- 來源：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- 原文：初始化代理建立「a claude-progress.txt file that keeps a log of what agents have done」。
- 每個代理結束時要「leaving the environment in a clean state at the end of a session」，定義為適合合併到主分支的程式碼。
- 每次工作要寫 commit 訊息，才能「revert bad code changes and recover working states」。
- 每個新工作階段先讀進度檔、git 紀錄與功能清單，再選下一項。

GitHub Issues 做法：狀態在 Issue，不在人的筆記。
- 關閉關鍵字讓 PR 合併時自動關 Issue（見第 5 節）。
- 本報告沒有找到「GitHub 官方推薦用 Issue 當交接單」的原文。這是從工單系統做法推出的建議，不是來源明文。

交接漏掉的常見原因（推論）：待交的證明只存在於前一個代理的上下文。解法是把「待交證明」寫成 Issue 內的清單，由登記表自動產生，不由代理記得寫。

## 8. 套到這個專案

專案現況：GitHub Issues 與 PR、CI、一份進度試算表加儀表板、一本設計圖冊（發佈的網頁）、Cloud Run 上的 demo。分支模型是 `dev` 為主幹、`demo` 為部署來源。

### 共通機制：證明登記表加總閘門（建議）

做法：

1. 在 repo 放一份登記表（例如 `proofs.yml`）。每一筆證明寫五個欄位：名稱、誰產生、什麼時候必須有（條件，例如「改了 `src/` 就必須有」）、怎麼檢查（一個指令）、新鮮度上限。
2. 一個總閘門工作讀登記表，逐筆執行檢查。這個工作永遠執行，不用路徑過濾（避開第 1 節陷阱）。
3. 總閘門設為必要檢查。
4. 「明確不需要」要有逃生口，仿 Kubernetes 的 `/release-note-none`。逃生口必須留下理由，並顯示在 PR 上，使用者看得到。
5. 登記表由使用者擁有核准權。代理不能自己改登記表，原因同 Anthropic 的 JSON 功能清單：清單被代理改短就失去意義。要用 CODEOWNERS 保護，但 CODEOWNERS 的官方文件我沒有讀，實作前必須查。
6. Issue 範本的「待交證明」清單由登記表產生。這樣交接時，新代理從 Issue 就看得到缺什麼。
7. 代理端加 Stop hook，在本機先跑總閘門。沒過就不讓代理宣告完成。

### 證明一：專案進度儀表板（試算表加儀表板）

現況問題：靠代理記得更新。

改法：

1. 進度的唯一來源是 GitHub Issues 與專案看板。試算表與儀表板只是衍生品，不手改。
2. PR 描述用 `Closes #n`。合併到預設分支時 Issue 自動關閉，看板狀態自動變 Done。先確認預設分支，否則關閉關鍵字無效。
3. 合併後由工作流程把 Issue 狀態寫進試算表。
4. 排程工作流程（例如每小時）比對「Issues 狀態」與「試算表內容」，並檢查試算表的 `最後同步時間` 欄位。超過期限就失敗並開一張 Issue。做法仿 dbt source freshness。排程可能延遲，期限要留餘裕。
5. 登記表的一筆：必須有條件為「任何 Issue 關閉」，檢查為「試算表筆數與 Issue 狀態一致」，新鮮度上限為你定的數字。

### 證明二：高層設計圖圖冊（發佈的網頁）

現況問題：代理改了結構卻漏更新圖。

改法：

1. 圖的來源檔放在 repo（專案已用 `diagram-design` skill 產生 HTML 與 SVG）。圖冊網頁由來源檔建置，不手改輸出。
2. 總閘門重新建置圖冊，與已提交輸出比對。有差異就失敗。固定工具版本。
3. 做一份「哪些路徑對應哪張圖」的對照表放進登記表。改到對應路徑卻沒有改圖，閘門失敗。
4. 有逃生口：`圖不需更新` 加理由。這樣「忘了」與「判斷不需要」可以區分。
5. 圖冊頁面印出建置的 commit。排程檢查比對圖冊版本與 `dev` 最新 commit，落後太多就亮紅燈。
6. 限制：路徑對照表只能抓「有改相關檔案」，抓不到「圖是否正確」。正確性仍需要使用者看圖。

### 證明三：可操作的 demo（Cloud Run）

現況問題：demo 版本落後，或沒驗證就說完成。

改法：

1. 部署時，Cloud Run 修訂版標上 commit SHA。`demo` 頁面或一個 `/version` 端點回報目前的 SHA。
2. 排程檢查比對 demo 的 SHA 與 `demo` 分支最新 commit。因為本專案規則是只在斷點才推 `demo`，所以 `dev` 領先 `demo` 是正常狀態。檢查只在「`demo` 分支最新 commit 與正在跑的版本不同」時失敗，不要把 `dev` 的領先算成過期。
3. 冒煙測試在部署後自動跑，結果附在部署紀錄。
4. 代理在 PR 附上操作截圖或錄影（Cursor、Devin 的做法）。總閘門檢查 PR 描述是否含附件連結。附件是代理自述，只能當輔助，不能當唯一證明。
5. 供應鏈證明（GitHub artifact attestations）可選。它能證明「這個 Cloud Run 映像檔由這個 commit 的 CI 建出」。這是加分，對本專案是否值得，屬於產品層決定。

### 使用者要求第四種、第五種證明時怎麼加

每加一種證明，只做四件事：

1. 在登記表加一筆：名稱、誰產生、必須有的條件、檢查指令、新鮮度上限。
2. 寫產生者：優先由來源自動衍生（輸出檔、報表），不由代理手寫。
3. 寫檢查指令：兩種擇一或並用。「重新產生後比對」抓漏更新。「時間戳記對照來源版本」抓過期。
4. 總閘門與 Issue 範本自動納入新條目，不必改它們。

登記表加一條「新增證明時必須同時新增檢查」的規則，避免有證明沒有檢查。

### 限制與未驗證項目

- 總閘門只能檢查「證明存在且新」，不能檢查「證明正確」。圖畫得對不對、demo 好不好用，仍需使用者看。
- 上述 GitHub 設定（CODEOWNERS、預設分支、規則集的必要檢查設定）屬於實作時必須對本專案查證的項目，本報告只引用了必要檢查與規則集的文件。
- 本報告沒有核對本專案目前的 CI 設定與 skill-flow 機制內容，改法是依使用者描述的現況寫成。

## 查不到的項目

- 21 CFR 820.30(j) DHF 條文與 ISO 13485 7.3.10 原文（eCFR 與 Federal Register 被導向阻擋頁）。
- SOC 2 Type 1 與 Type 2 的 AICPA 原文。
- ISO/IEC 27001 條款 7.5 原文（iso.org 403，付費標準）。
- SLSA 規格明文要求「缺 provenance 即失敗」。
- Vanta 年度政策審查的排程說明。
- Cucumber 或 Gherkin 官方「可執行規格」原文。
- Structurizr 官方的「圖過期檢查」指令範例。
- GitLab 官方文件的「last reviewed」欄位規範。
- Claude Code Stop hook 的 `stop_hook_active` 原文。
- dbt `warn_after`、`error_after`、`loaded_at_field` 的定義頁沒有讀。
- Cursor 官方文件網址被導向其他網站，Cursor 只引用 changelog 一句。
- GitHub CODEOWNERS 官方文件沒有讀。
- NIST OSCAL 與 CSWP 53 的內容以搜尋摘要為準，沒有逐段讀完。
