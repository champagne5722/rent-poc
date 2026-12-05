# AI 代理可靠完成多步驟工作的做法調查（#600，2026-12-05）

## 結論

1. 目前最可靠的組合是：用程式決定步驟順序與完成條件（工作流程引擎或 hook），再用固定的測試與規格當檢查依據，最後把每次失敗寫成永久的迴歸案例。
2. 能用程式保證的部分是「某個動作能不能發生」與「某個步驟有沒有被跑過」。例子是 hook 擋下工具呼叫、狀態機只允許合法的下一步、CI 檢查檔案是否更新。
3. 不能用程式保證的部分是模型在步驟裡的判斷。記錯使用者的決定、漏讀指示、審查者與作者犯同樣的錯，這些只能降低機率，不能歸零。
4. 找不到任何來源，在開放式代理工作上，以第三方證據宣稱 100% 的流程遵循。有「保證」字樣的來源（Rasa、AWS、PCAS 論文）都限定在窄條件內，或是廠商自己的說法。權威來源反而明說做不到：OpenAI 說提示注入「unlikely to ever be fully solved」，Anthropic 的 eval 文章把迴歸測試的目標訂為「nearly 100%」而非 100%，Böckeler 寫「no 100% guarantee」。
5. 「出一次錯，就把那個錯變成檢查」有一手來源支持（Anthropic eval 文章、OpenAI harness engineering、Hamel Husain），但前提是那個錯能寫成程式可判斷的條件。判斷不了的錯，只能改成流程中的人工確認點。

## 總表

| 做法 | 保證什麼 | 不保證什麼 | 主要來源 |
|---|---|---|---|
| 1. 程式決定順序（工作流程、狀態機、圖、durable execution） | 步驟順序由程式決定；中斷後從檢查點續跑；已完成的步驟不重跑 | 每個步驟內部模型的輸出正確；步驟定義本身沒有漏 | Anthropic Building effective agents；12-factor agents；LangGraph durable execution；Temporal |
| 2. loop engineering 與 graph engineering | 名稱，沒有獨立的保證 | 一切。兩者都是第 1 項與 harness 的別名或子集 | Osmani；LangChain 2026-07-22；IBM |
| 3. 規格先行（Spec Kit、Kiro） | 規格、計畫、任務三份文件互相對應；Kiro 能從需求產生屬性測試 | 代理照規格做；規格本身正確 | GitHub blog；Kiro docs；Böckeler |
| 4. 評測與迴歸案例 | 已寫成案例的失敗，每次都會被偵測 | 沒寫成案例的失敗；案例與真實使用相符 | Anthropic Demystifying evals；Hamel Husain |
| 5. 獨立審查（maker 與 checker、LLM 評審） | 多一層檢查，能抓到部分錯誤 | 抓到全部；審查者沒有自己的偏見 | MT-Bench 論文；自我偏好論文；自我修正論文；CriticGPT |
| 6. 脈絡與記憶管理 | 把決定寫進檔案後，換對話也讀得到；壓縮後可重新注入 | 代理一定會讀、讀了一定照做；寫入的內容正確 | Anthropic context engineering；OpenAI harness；Zep；MINJA |
| 7. 宣稱 100% 的流程遵循 | 窄條件下的保證 | 開放式工作 | Rasa；AWS；PCAS；OpenAI Atlas |

## 1. 用程式決定步驟順序

**Anthropic：workflows 與 agents 的差別**
- 來源：https://www.anthropic.com/engineering/building-effective-agents
- 日期：2024-12-19
- 原文：「Workflows are systems where LLMs and tools are orchestrated through predefined code paths.」
- 原文：agents 是「LLMs dynamically direct their own processes and tool usage」。
- 說明：Anthropic 把「程式決定路徑」稱為 workflow，把「模型決定路徑」稱為 agent。文章建議從最簡單的做法開始。workflow 適合「predictability and consistency」。文章也指出 agent 有「the potential for compounding errors」，並建議用最大迭代次數等停止條件。
- 保證什麼：架構上的分野。文章沒有給任何可靠度數字。
- 不保證什麼：文章沒有承諾 workflow 內每個 LLM 呼叫的輸出正確。

**12-factor agents（Factor 8：Own your control flow）**
- 來源：https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-08-own-your-control-flow.md
- 作者：Dex Horthy（HumanLayer）。頁面沒有顯示日期，查不到確切發表日。
- 原文：「If you own your control flow, you can do lots of fun things.」
- 原文：「Build your own control structures that make sense for your specific use case.」
- 說明：由應用程式持有迴圈，就能中斷與續跑。該頁沒有任何可靠度數字，也沒有保證的說法。

**LangGraph durable execution**
- 來源：https://docs.langchain.com/oss/python/langgraph/durable-execution 與 https://docs.langchain.com/oss/langgraph/checkpointers
- 日期：頁面未標示，查不到。
- 說明：checkpointer 在每個 super-step 存狀態，使流程能在中斷或失敗後續跑。開發者必須啟用 checkpointer、傳入 thread_id，並在正式環境用持久儲存。記憶體型的 saver 重啟後會遺失全部檢查點（頁面原文：`MemorySaver` 與 `InMemorySaver` 存在 RAM）。
- 保證什麼：從最後一個檢查點續跑。
- 不保證什麼：節點內的模型輸出正確。有副作用的操作必須由開發者包成 task，才不會重複執行（此點來自搜尋摘要，未在頁面逐字查證）。

**Temporal（durable execution）**
- 來源：https://temporal.io/blog/of-course-you-can-build-dynamic-ai-agents-with-temporal 與 https://docs.temporal.io/ai
- 日期：部落格日期查不到（搜尋結果標示 2025）。
- 說明：orchestration 程式必須是確定性的，LLM 與工具呼叫放在 activity。當機後重播事件歷史，不重複 LLM 呼叫。這是廠商文件。
- 保證什麼：流程狀態不遺失、已完成的呼叫不重做。
- 不保證什麼：LLM 在 activity 裡的決定正確。

**Harness engineering**
- 來源：https://openai.com/index/harness-engineering/
- 作者：Ryan Lopopolo（OpenAI）。日期：2026-02-11。
- 原文：架構規則「enforced mechanically via custom linters (Codex-generated, of course!) and structural tests.」
- 原文：「Because the lints are custom, we write the error messages to inject remediation instructions into agent context.」
- 說明：用自訂 linter 與結構測試強制規則，錯誤訊息直接寫成給代理看的修正指示。這是把「檢查」做成程式的最直接一手例子。
- 不保證什麼：文章沒有 linter 抓到多少缺陷的數字。文章自己說這套做法「should not be assumed to generalize without similar investment」。Martin Fowler 的評論指出 OpenAI 有利益關係（https://www.martinfowler.com/articles/exploring-gen-ai/harness-engineering-memo.html，日期未取得）。

**Anthropic 長時間代理的 harness**
- 來源：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- 日期：2025-11-26
- 原文：「It is unacceptable to remove or edit tests because this could lead to missing or buggy functionality.」
- 說明：功能清單用 JSON，起始全部標為失敗，代理只能改 passes 欄位，每次做一個功能並 commit。已觀察到的失敗：過早宣告完成、沒做端對端測試就標為通過。文章承認「單一通用代理是否最好」仍不清楚。

## 2. loop engineering 與 graph engineering

**loop engineering**
- 出處：查不到單一明確的命名者。最接近的來源如下。
  - Peter Steinberger 的 X 貼文：「You shouldn't be prompting coding agents anymore. You should be designing loops that prompt your agents.」連結：https://x.com/steipete/status/2063697162748260627 。貼文日期以第三方資料為準，約 2026-06-07，未直接讀到原貼文。
  - Addy Osmani 的文章 https://addyosmani.com/blog/loop-engineering/ ，日期 2026-06-07（O'Reilly 於 2026-06-22 轉載：https://oreilly.com/radar/loop-engineering）。他引用 Steinberger，並引用 Boris Cherny（Claude Code 負責人）說他不再寫提示，而是寫 loop。Cherny 的說法只見於 Rohan Paul 的轉述貼文，沒讀到 Cherny 本人的貼文。
  - IBM：https://www.ibm.com/think/topics/loop-engineering ，日期 2026-07-17。
- 定義（Osmani）：「Loop engineering is replacing yourself as the person who prompts the agent. You design the system that does it instead.」
- 定義（IBM）：「Loop engineering is the practice of designing agentic workflows, or loops, that iteratively guide AI agents.」IBM 說它是「emerging agentic engineering practice」，沒有指名命名者。
- 與第 1 項的關係：Osmani 寫 loop「sits one floor above the harness」。loop 加上計時器、派出輔助代理、把輸出回饋給自己。LangChain 寫「a loop is just a directed, cyclic graph」。
- 可靠度：Osmani 明說「Verification is still on you.」，並說即使有獨立驗證的子代理，「done」也是「a claim and not a proof」。IBM 寫「A checker agent is still an agent」。

**graph engineering**
- 出處：LangChain 文章寫它「surfaced this weekend, kicked off by this tweet」，貼文是 Steinberger 的帳號（steipete）。貼文只以截圖呈現，文字查不到。
- 文章：https://www.langchain.com/blog/3-years-of-graph-engineering-with-langgraph ，作者 Sydney Runkle 與 Harrison Chase，日期 2026-07-22。
- 定義：把代理系統表示成圖，節點做事，邊決定下一步。文章稱它為狀態機，能限制代理行為。
- 原文：「Loop engineering isn't an alternative to graphs, so much as a simple version of them.」
- 原文：「It's the latest name for a well established approach to building reliable agents.」
- 關係：graph engineering 等於第 1 項的「用程式決定順序」，LangChain 自己稱它是既有做法的新名稱。對開放式工作，LangChain 建議用 harness（Deep Agents）而非固定的圖。
- 注意：LangChain 賣 LangGraph，這篇文章有利益關係。

## 3. 規格先行的開發

**GitHub Spec Kit**
- 來源：https://blog.github.com/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/
- 作者：Den Delimarsky。日期：2025-09-02。
- 原文：「Specs become the shared source of truth.」
- 原文：「The AI will make reasonable assumptions, and some will be wrong.」
- 說明：流程是規格、計畫、任務，任務拆成可測試的小塊。文章要求人在每個階段檢查：「The AI generates the artifacts; you ensure they're right.」文章沒有討論代理不照規格做的情況。

**Kiro**
- 來源：https://kiro.dev/docs/specs/correctness/ （日期未標示，查不到）
- 說明：產生 requirements.md（EARS 格式）、設計文件、tasks.md。Kiro 會從需求抽出「屬性」並產生屬性測試（property-based test），這是從規格到測試的程式化對應。文件限制：只在 IDE 可用，不是每條需求都能對應成屬性，屬性測試預設為選用。

**獨立評論**
- 來源：https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html ，作者 Birgitta Böckeler（Thoughtworks），日期 2025-10-15。
- 原文：Spec Kit 的 checklist 由 AI 解讀，「there is no 100% guarantee that they will be respected.」
- 原文：「frequently saw the agent ultimately not follow all the instructions」。
- 說明：她觀察到代理忽略規格註記，也看過代理過度照做。Tessl 同一份規格多次產生的程式碼不同。她也指出審查大量 markdown 的負擔。
- 保證什麼：規格當唯一來源，能讓人審查「要做什麼」。
- 不保證什麼：代理照規格做。只有當規格能轉成可執行的測試（例如 Kiro 的屬性測試），才有程式可驗證的檢查。

## 4. 評測與迴歸案例

**Anthropic**
- 來源：https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents ，日期 2026-01-09。
- 原文：「Converting user-reported failures into test cases ensures your suite reflects actual usage」。
- 說明：文章建議從真實失敗取 20 到 50 個簡單任務起步。把評測分成兩類。capability eval 從低通過率開始。regression eval「should have a nearly 100% pass rate」，用來確認舊能力沒退步。
- 評分器：程式型評分器快、便宜、可重現，但對合理的變化很脆弱。模型型評分器有彈性，但不確定、較貴，且「Requires calibration with human graders」。
- 可靠度指標：pass@k 是 k 次至少一次成功，pass^k 是 k 次全部成功。pass^k 隨 k 增加而下降，一致性重要時看它。
- 限制：評測可能「create false confidence if it doesn't match real usage patterns」。文章建議不要只看分數，要讀 transcript。

**τ-bench（pass^k 的出處）**
- 來源：https://arxiv.org/abs/2406.12045 ，作者 Yao、Shinn、Razavi、Narasimhan，日期 2024-06-17。
- 原文：agents are「quite inconsistent (pass^8 <25% in retail)」。
- 說明：當時的 gpt-4o 在零售任務 pass^1 約 61%，pass^8 掉到約 25%。這是 2024 年的模型，新模型的數字查不到。意義是：同一個任務重做多次，一致成功的機率會快速下降。

**Hamel Husain**
- 來源：https://hamel.dev/blog/posts/evals/ ，日期 2024-03-29。
- 原文：「I often run Level 1 evals on every code change.」
- 原文：「We continuously update them based on new failures we observe in the data.」
- 說明：第 1 級是便宜的斷言測試，每次改動都跑。新的失敗持續加進測試集。模型評審必須對照人工評分，追蹤兩者的相關性。

**OpenAI harness 的補充**：OpenAI 用 CI 檢查文件是否與程式同步（https://openai.com/index/harness-engineering/）。這是「檢查某個東西有沒有更新」的實例。

## 5. 獨立審查

- LLM 評審與人類的一致率：Zheng 等人（MT-Bench）報告 GPT-4 等評審「achieving over 80% agreement」，並列出三種偏誤「position, verbosity, and self-enhancement biases」。來源：https://arxiv.org/abs/2306.05685 ，日期 2023-06-09（最後修訂 2023-12-24）。80% 是與人類之間的一致率，不是抓錯率。
- 自我偏好：Panickssery、Bowman、Feng 發現評審模型會給自己的輸出較高分，且自我辨識能力與偏好強度呈線性相關。來源：https://arxiv.org/abs/2404.13076 ，日期 2024-04-15。含義：用同一個模型審查它自己的產出，不獨立。後續研究（arXiv:2504.03846）指出推論時的長思考鏈能減輕有害的自我偏好，但我只讀到搜尋摘要，未逐字查證。
- 自我修正：Huang 等人（Google DeepMind 與 UIUC）寫「LLMs struggle to self-correct their responses without external feedback」。來源：https://arxiv.org/abs/2310.01798 ，日期 2023-10-03，修訂 2024-03-14（ICLR 2024）。外部回饋（測試、linter、檔案狀態）比模型自評可靠。
- CriticGPT：OpenAI 的論文「LLM Critics Help Catch LLM Bugs」（https://arxiv.org/abs/2407.00215 ，2024-06）。搜尋摘要有互相衝突的數字（85% 對 24%），我沒有逐字查證論文，所以不引用任何偵測率。論文承認批評模型會幻想出不存在的 bug。
- 多代理失敗：Cemri 等人，「Why Do Multi-Agent LLM Systems Fail?」（https://arxiv.org/abs/2503.13657 ，2025-03-17，v3 於 2025-10-26）。原文：「performance gains on popular benchmarks are often minimal」。他們把失敗分成三類：系統設計、代理間錯位、任務驗證與終止。摘要沒有可用的修正方法。
- Osmani 與 IBM 都說：檢查者代理仍是代理，「done」只是宣稱。
- 結論：查不到「maker 與 checker 能把錯誤率降到多少」的可靠上限數字。有數字的是評審與人類的一致率（約 80% 以上）與已知偏誤。獨立性（不同模型、不同脈絡、用外部工具驗證）比「再加一個代理」重要，這一點由自我偏好與自我修正兩篇論文間接支持。

## 6. 脈絡與記憶管理

**壓縮會遺失指示**
- 來源：https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents ，日期 2025-09-29。
- 原文：「overly aggressive compaction can result in the loss of subtle but critical context」。
- 說明：脈絡越滿，模型回想資訊的準確度越低（文章稱 context rot）。對策是壓縮時先求回想率，再求精準，並把筆記存到脈絡視窗之外（structured note-taking）。子代理用乾淨脈絡工作，只回傳 1,000 到 2,000 token 的摘要。這也是子代理交接會漏事的結構原因：摘要本身有損。

**決定寫進版本控制**
- OpenAI harness：「The repository's knowledge base lives in a structured `docs/` directory treated as the system of record.」並說存在聊天或文件裡、沒編進 repo 的知識，代理看不見。AGENTS.md 只當目錄，因為單一大檔案「rots instantly」。有循環執行的代理掃描過期文件並開修正 PR。來源：https://openai.com/index/harness-engineering/ ，2026-02-11。
- Anthropic 長時間代理：用 git 歷史加進度檔，讓新一輪對話接得上。來源：https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents ，2025-11-26。

**知識圖譜式記憶**
- Zep：Rasmussen 等人，https://arxiv.org/abs/2501.13956 ，2025-01-20。時間感知的知識圖譜，保留事實的有效期間。作者報告 DMR 準確率 94.8% 對 MemGPT 的 93.4%，LongMemEval 最多提升 18.5%，延遲降 90%。這些是作者自己的評測，未查到獨立複現。

**自動記憶寫錯**
- MINJA：Dong 等人，https://arxiv.org/abs/2503.03704 ，v5 於 2026-02-12。只靠一般提問就能把惡意紀錄寫進代理記憶；早期版本報告注入成功率 98.2%，後續誘發惡意推理的成功率 76.8%（未確認後續版本是否更動）。這是攻擊情境，但說明記憶內容本身需要驗證。
- 一般的記憶寫錯（非攻擊）沒有查到有數字的一手研究。

**保證什麼、不保證什麼**：寫進檔案能讓內容跨對話存在。不保證代理讀取，也不保證讀了照做，更不保證寫入的內容正確。

## 7. 宣稱 100% 的來源，與明說做不到的來源

**有「保證」字樣的來源，與其條件**
- Rasa CALM：https://rasa.com/blog/beyond-llm-hype-rethinking-agents-for-production ，2024-02-12。原文：「A guarantee that users can't override your business logic through prompt injection.」業務邏輯由確定性引擎執行，頁面未說明機制與條件。這是廠商說法，沒有獨立驗證。
- AWS Bedrock Automated Reasoning checks：https://aws.amazon.com/about-aws/whats-new/2025/08/automated-reasoning-checks-amazon-bedrock-guardrails ，2025-08-06。原文：「deliver up to 99% accuracy at detecting correct responses from LLMs」。定義是偵測「LLM 回答是否正確」的準確度，不是代理流程遵循。頁面沒有測試條件，是廠商說法。
- PCAS（Policy Compiler for Secure Agentic Systems）：https://arxiv.org/abs/2602.16708 ，2026-02-18，v4 於 2026-10-12。用 Datalog 寫政策，對每個工具呼叫做執行期檢查，擋下或放行。摘要沒有給遵循率數字，也沒有寫明威脅模型。限定在「政策能寫成形式規則」的動作上。
- Claude Code hooks：https://code.claude.com/docs/en/hooks-guide.md 原文：「certain actions always happen rather than relying on the LLM to choose to run them」。保證的是 hook 一定被執行，不是代理的整體行為。環境能力細節見 claude-code-enforcement-2026-12-05.md。

**明說做不到 100% 的來源**
- OpenAI：https://openai.com/index/hardening-atlas-against-prompt-injection/ ，2025-12-22。原文：「Prompt injection, much like scams and social engineering on the web, is unlikely to ever be fully "solved".」OpenAI 的對策是分層：對抗訓練、監控、確認提示。
- Anthropic：迴歸評測目標寫「nearly 100% pass rate」（見第 4 節），且文章寫代理有「compounding errors」的風險。
- Böckeler：「there is no 100% guarantee that they will be respected.」
- Osmani：驗證仍在人身上。
- 英國 NCSC 的類似說法只見於新聞摘要，我沒有讀到原文，不引用。

**判讀**：能被「保證」的都是窄命題：某個函式一定被呼叫、某個動作被政策擋下、某個狀態轉換合法。沒有來源保證「模型每次都正確理解並遵守使用者的決定」。

## 8. 能直接搬到 Claude Code 主控加子代理協作的

環境能力以 claude-code-enforcement-2026-12-05.md 為準，此處不重查。

| 做法 | 怎麼搬 | 前提 |
|---|---|---|
| 程式決定順序 | 用 Workflow 工具，由腳本決定 `agent()` 的順序，中間結果存在腳本變數，可續跑。另一條路是用檔案記錄狀態，由 PreToolUse hook 比對狀態後放行或擋下 | Workflow 內每個 `agent()` 是否觸發 hook，環境調查標為查不到，必須先實測。hook 的狀態機要自己寫，文件沒有範例 |
| 完成前的檢查 | 用 Stop hook 或 TaskCompleted hook，擋下「結束」直到檢查通過（例如規格檔已更新、決定紀錄已寫入）。回傳 reason 讓代理知道缺什麼 | 檢查必須是 command hook 能判斷的檔案或狀態條件。Stop hook 連續擋下 8 次會被覆寫，要用 `stop_hook_active` 避免迴圈 |
| 把失敗變成檢查 | 每次出錯，加一條 hook 或 CI 檢查，錯誤訊息寫成給代理的修正指示（OpenAI 做法）。同時把案例存進固定的迴歸清單 | 失敗必須能寫成程式判斷的條件。放在受管理設定，hook 才不會被專案設定關閉（`disableAllHooks` 的漏洞） |
| 規格先行 | 規格檔放 repo，任務表由規格產生，CI 檢查每個任務對應到測試。可參考 Spec Kit 的規格、計畫、任務三層 | 規格要能轉成可執行測試才有程式驗證，否則只是給人審查 |
| 迴歸案例 | 建立 20 到 50 個來自真實失敗的案例，用 pass^k 看一致性，每次改流程都跑 | 要有可重現的環境，且跑評測的成本可接受。環境調查沒有 agent hook 每次費用的資料，查不到 |
| 獨立審查 | 審查用另一個子代理，且優先用外部工具（測試、linter、檔案比對）而非模型自評。審查子代理不要看到作者的推理 | 子代理 frontmatter 的 hook 只在該子代理有效。審查結果仍是「宣稱」，要有人或程式檢查把關 |
| 脈絡與記憶 | 使用者的決定寫進 repo 檔案（決定紀錄），用 SessionStart 的 `compact` matcher 在壓縮後重新注入摘要。主控交接時用 PostToolUse 或 Stop hook 檢查交接檔是否更新 | 注入的內容有 10,000 字元上限。壓縮後 hook 先前加入的上下文會被摘要掉，所以必須用 SessionStart 重新注入 |
| 防範自動記憶寫錯 | 把重要決定放在 repo 內可審查的檔案，不依賴 auto memory。用 CI 或 hook 檢查決定檔與記憶索引是否一致 | 沒有一手研究給出一般記憶寫錯的比率，查不到 |

## 查不到的項目

1. loop engineering 與 graph engineering 的最初貼文全文與確切發表時間。Steinberger 的貼文本文未讀到，只能引用 Osmani 與 LangChain 對它的轉述。Boris Cherny 本人的原話未讀到。
2. maker 與 checker 能降低多少錯誤率的可靠上限數字。查到的只有評審與人類的一致率（80% 以上）與偏誤研究。CriticGPT 的偵測率因來源衝突，未引用。
3. 任何第三方獨立驗證的 100% 流程遵循。
4. Workflow 內每個代理是否觸發 hook（環境調查已標為查不到）。
5. 一般性記憶寫錯（非攻擊）的一手量化研究。
6. 12-factor agents、LangGraph 文件、Temporal 部落格、Kiro 文件的發表日期。
7. CriticGPT 論文與 Martin Fowler 的 harness engineering memo 只讀到搜尋摘要，未逐字查證。
8. 英國 NCSC 對提示注入的原文聲明。

方法備註：本調查直接用 WebFetch 讀原文，沒有另派 web-fetch 子代理。標示「搜尋摘要」的內容未逐字查證，使用前建議再核對原文。
