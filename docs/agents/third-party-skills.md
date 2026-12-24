# 第三方 Skill 的核可（#1366）

第三方 Skill 的內容必須和核可的版本相同。內容被改、增加或刪除，而核可紀錄沒有更新時，CI 失敗。

## 檢查什麼

- 核可紀錄是 `.claude/skill-approvals.json`。`.claude/skills/` 底下每個資料夾都必須在裡面分類：`own`（自己寫的）或 `third-party`（第三方）。沒有分類的資料夾讓檢查失敗。紀錄有、資料夾不存在，也失敗。
- 分類的依據寫在每一筆的 `basis`：git 紀錄、檔頭（作者、授權）、授權檔。分不出來的當第三方。
- 第三方每一筆必須有四個欄位。`source` 是來源。`sourceVersion` 是來源版本，查不到就寫「不明」並寫查過什麼。`localChanges` 是本機改了什麼與原因，沒改寫「無」。`files` 是每個檔的 sha256。訊息會列出哪個檔被改、增加或刪除。
- 每個資料夾（自己寫的也算）的 `SKILL.md` 另外查兩種指令，判斷表在下一節。確實需要的，逐條列在那一筆的 `commands`（`kind`、`text`、`reason`），`reason` 寫為什麼需要。紀錄列了、`SKILL.md` 已經沒有的指令也失敗，避免紀錄越積越多。
- 檢查程式是 `scripts/hooks/skill-flow/skill-approval.mjs`，測試是 `skill-approval-1366.test.mjs`。它由 `npm run test:scripts` 執行，也就是 CI 必要檢查 `skill-flow-tests`。這個工作對每個目標分支是 `dev` 的 PR 執行，沒有路徑篩選，所以只改 `.claude/skills/` 的 PR 也會跑到。
- 不連網路、不執行 Skill 裡的任何程式，只讀檔。實測約 50 毫秒。

## 判斷表

規則收斂：看不懂的寫法當成有。不去猜各種 shell 寫法。

載入時自動執行的指令（`kind: auto-run`）：

| 寫法 | 算不算 |
| -- | -- |
| `SKILL.md` 任一行含 `` !` ``（驚嘆號接反引號） | 算 |
| 開頭是 ` ``` ` 或 `~~~` 後面接 `!` 的區塊 | 算 |
| 檔頭有 `hooks` 鍵 | 算 |
| 其他檔（`rules/`、`references/` 等）裡的同樣寫法 | 不算：載入時只處理 `SKILL.md`，其他檔是代理讀到才用 |
| 單字尾端的 `!`，例如 Tailwind 的 `h-8!` | 不算：`!` 前面不是空白，也不接反引號的話不會被認成指令 |

預先核准會下載並執行網路程式的指令（`kind: pre-approved`），看檔頭的 `allowed-tools`（單行、逗號、YAML 清單、方括號、折行都讀）：

| 寫法 | 算不算 |
| -- | -- |
| 非 shell 的工具：`Read`、`Grep`、`WebFetch`、`mcp__*` | 不算 |
| `Bash`、`Bash()`、`Bash(*)`（預先核准任意指令） | 算 |
| 指令名稱含萬用字元、變數設定（`FOO=1 x`）、`$`、`|`、`;`、`&`、引號、括號、重新導向 | 算（看不懂） |
| `npx` 沒有 `--no-install` 或 `--no` | 算 |
| `npx --no-install …` | 不算：套件不在本機就失敗，不會下載 |
| `bunx`、`pnpx`、`uvx`、`curl`、`wget` | 算 |
| `bash`、`sh`、`zsh`、`eval`、`exec`、`source`、`env`、`sudo`、`xargs`、`node`、`deno`、`bun`、`python`、`python3`、`ruby`、`perl`、`php` 等能執行任意程式的指令 | 算 |
| `npm`、`pnpm`、`yarn`、`pip`、`cargo`、`go` 等，子指令不是 `run`、`test`、`ls`、`list`（例如 `dlx`、`exec`、`install`、`add`） | 算 |
| `npm run …`、`npm test` | 不算 |
| 其他本機指令，例如 `antd info*`、`which antd`、`git status*` | 不算 |
| 檔頭不存在、沒有結尾，或括號沒有配對 | 算（看不懂） |

這張表的實作是 `skill-approval.mjs` 的 `classifyAllowedTool` 與 `inspectSkillMd`，測試「預先核准的判斷表」逐條對照。

## 更新第三方 Skill 的步驟

1. 先看差異：用新版覆蓋或修改後，`git diff --stat -- .claude/skills/<名稱>` 與 `git diff -- .claude/skills/<名稱>`。每個變動的檔都要看過，特別是 `SKILL.md` 的檔頭與有 `` !` `` 的行。
2. 不要把新增的自動執行或預先核准的指令直接放行。能拿掉就拿掉。確實需要時，才在核可紀錄的 `commands` 逐條列出並寫原因。
3. 更新來源資訊：`sourceVersion` 寫新的 commit 或版本，`localChanges` 寫這次保留或重做的本機修改與原因。
4. 重算雜湊：執行 `npm run skills:approve`。它重算每個第三方的 `files`，並印出哪些檔「改了」「多了」「少了」。確認印出的檔和第 1 步看過的差異相同。它不替人決定分類、來源與指令。
5. 執行 `npm run skills:check`（或 `npm run test:scripts`）確認通過，再 commit。核可紀錄的 diff 必須和 Skill 的 diff 在同一個 commit。
6. 新增一個 Skill 資料夾時，先在核可紀錄加一筆（`origin`、`basis`，第三方還要 `source`、`sourceVersion`、`localChanges`），再執行 `npm run skills:approve` 補上 `files`。

PR 本文必須寫出：看過哪些檔的差異、`commands` 有沒有新增、來源版本從哪個變到哪個。

## 安裝工具的 `skills-lock.json` 雜湊

`skills-lock.json` 的 `computedHash` 由安裝工具（`skills`，#1222 用 1.12.2）算。算法讀自該版本的公開原始碼（`dist/_chunks/discovery.mjs` 的 `computeSkillFolderHash`），#1366 用 #1222 安裝當時的 22 個檔重算，結果和記錄的 `837ecde5…` 相同：

- 收集資料夾內所有檔，排除 `metadata.json` 與 `.git`、`__pycache__`、`__pypackages__`。
- 路徑用 `/`，依位元組排序。
- 依序送進 sha256：路徑、NUL、內容的位元組長度、NUL、內容。內容不含 NUL 位元組而且有 CRLF 時，先換成 LF。

`node scripts/hooks/skill-flow/skill-approval.mjs --installer-hash <名稱>` 用同一個算法印出現在資料夾的雜湊。它不能直接比對 `skills-lock.json`。本機修改過的 Skill 一定不同，例如 `shadcn` 的 `SKILL.md`。所以核可紀錄另存逐檔雜湊。`skills-lock.json` 的雜湊記在 `shadcn` 那一筆的 `upstreamTreeHash`，代表安裝當時的來源內容。
