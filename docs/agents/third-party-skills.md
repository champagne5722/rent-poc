# 第三方 Skill 的核可（#1366）

第三方 Skill 的內容必須和核可的版本相同。內容被改、增加或刪除，而核可紀錄沒有更新時，CI 失敗。

## 檢查什麼

- 核可紀錄是 `.claude/skill-approvals.json`。`.claude/skills/` 底下每個資料夾都必須在裡面分類：`own`（自己寫的）或 `third-party`（第三方）。沒有分類的資料夾讓檢查失敗。紀錄有、資料夾不存在，也失敗。
- 分類的依據寫在每一筆的 `basis`：git 紀錄、檔頭（作者、授權）、授權檔。分不出來的當第三方。
- 第三方每一筆必須有四個欄位。`source` 是來源。`sourceVersion` 是來源版本，查不到就寫「不明」並寫查過什麼。`localChanges` 是本機改了什麼與原因，沒改寫「無」。`files` 是每個檔的 sha256。訊息會列出哪個檔被改、增加或刪除。
- 每個資料夾（自己寫的也算）的 `SKILL.md` 另外查兩種指令，判斷表在下一節。確實需要的，逐條列在那一筆的 `commands`（`kind`、`text`、`reason`），`reason` 寫為什麼需要。紀錄列了、`SKILL.md` 已經沒有的指令也失敗，避免紀錄越積越多。
- `.claude/skills/` 第一層只能是 Skill 資料夾。出現符號連結就失敗，Skill 資料夾裡的符號連結也失敗：連到外面的內容，核可紀錄比對不到。必須改成複製安裝。第一層出現不是資料夾的檔，一律不認得，也失敗。git 列到的路徑是資料夾時也失敗，例如用 `git clone` 或 submodule 放進來的子倉庫。原因相同：必須把檔案直接放進這個 repo。檔名不是合法 UTF-8 時，同樣失敗，不會無聲略過。
- 檔案清單來自 git：追蹤的檔，加上沒有被 `.gitignore` 排除的新檔。本機與 CI 的差異如下。個人的全域忽略設定（`core.excludesFile`）只影響本機，會讓本機少看到一些新檔。還沒提交的新檔只在本機看得到，CI 只看已提交的內容。被 `.gitignore` 排除的資料夾與暫存檔（例如 `__pycache__/`）不檢查。被追蹤的檔，即使符合 `.gitignore`，照樣比對。
- 檢查程式是 `scripts/hooks/skill-flow/skill-approval.mjs`，測試是 `skill-approval-1366.test.mjs`。它由 `npm run test:scripts` 執行，也就是 CI 必要檢查 `skill-flow-tests`。這個工作對每個目標分支是 `dev` 的 PR 執行，沒有路徑篩選，所以只改 `.claude/skills/` 的 PR 也會跑到。
- 不連網路、不執行 Skill 裡的任何程式，只讀檔。

## 判斷表

規則收斂：看不懂的寫法當成有。不去猜各種 shell 寫法。每一列有一個編號，測試用同一組編號，文件與測試的編號不同時測試失敗。

### 載入時自動執行的指令（`kind: auto-run`）

依據是官方文件「Advanced patterns」底下的「Inject dynamic context」一節：https://code.claude.com/docs/en/skills 。官方的定義有三點。第一，`` !`<command>` `` 在 Skill 內容送給模型之前執行。第二，這個寫法只在 `!` 位於行首，或緊接在空白後面時才被認得，`` KEY=!`cmd` `` 不會執行。第三，多行寫法是以 ` ```! ` 開頭的區塊。

官方沒有寫的部分，照實寫在表裡。官方文件沒有明說是不是只處理 `SKILL.md`，本專案採「只看 `SKILL.md`」的判斷，理由是官方描述的對象都是 Skill 的本文。

| 編號 | 寫法 | 算不算 |
| -- | -- | -- |
| A1 | `SKILL.md` 的行首或空白後面有 `` !` `` | 算（官方定義） |
| A2 | `!` 前面是其他字元，例如 `` KEY=!`cmd` ``、`` a!`b` ``，或 Tailwind 的 `` `h-8!` `` | 不算（官方定義：不執行） |
| A3 | 以 ` ```! ` 開頭的區塊 | 算（官方定義） |
| A4 | 以 `~~~!` 開頭的區塊 | 算（官方沒有寫，收斂規則） |
| A5 | 檔頭有 `hooks` 鍵 | 算（官方文件：檔頭的 hooks 是 Skill 的 hook 定義） |
| A6 | 其他檔（`rules/`、`references/` 等）裡的同樣寫法 | 不算（官方沒有明說，本專案的判斷，見上） |

### 預先核准的指令（`kind: pre-approved`）

看檔頭的 `allowed-tools`。官方文件的格式是空白或逗號分隔的字串，或 YAML 清單。單行、逗號、YAML 清單、方括號、折行都讀得到。

這一節只列「可以的寫法」，不列危險的指令。不在可以清單裡的寫法，一律算，必須逐條列在核可紀錄的 `commands` 並寫原因。可以的 Bash 寫法只留現在真的用到的兩種：`antd` 的唯讀子指令與 `which <字面名稱>`。

| 編號 | 寫法 | 算不算 |
| -- | -- | -- |
| B1 | 非 shell 的工具：`Read`、`Grep`、`Glob`、`Edit`、`Write`、`WebFetch`、`WebSearch`、`Skill`、`Task`、`TodoWrite`、`AskUserQuestion`（可以帶括號的範圍） | 不算 |
| B2 | 其他工具：`mcp__` 開頭的、`PowerShell`、`Shell`、`NotebookEdit`、沒看過的名稱 | 算 |
| B3 | 沒有範圍的 `Bash`、`Bash()`、`Bash(*)` | 算（預先核准任意指令） |
| B4 | `antd` 加下列子指令之一：`info`、`doc`、`demo`、`token`、`semantic`、`design.md`、`list`、`changelog`、`usage`、`lint`、`doctor`、`env` | 不算 |
| B5 | 其他 `antd` 子指令：`migrate`、`setup`（寫設定）、`upgrade`、`bug`、`bug-cli`、`mcp`，或沒有子指令 | 算 |
| B6 | `which <字面的指令名稱>`，名稱第一個字元不是 `-`。名稱後面可以接結尾的 ` *` 或 `:*`（程式先去掉結尾的萬用字元，再數名稱，所以 `which antd *` 與 `which antd:*` 和 `which antd` 同樣判成不算） | 不算。`which *`、`which antd*`、寫出兩個以上的名稱（`which antd foo`）、`which -a` 都算 |
| B7 | 指令含 shell 特殊字元：管線符號、分號、`&`、`$`、反引號、括號、引號、重新導向、`=`（變數設定）、中間的 `*` | 算（看不懂） |
| B8 | 第一個字後面直接接萬用字元，例如 `np*`、`npm*`、`git*`、`antd*` | 算（不是完整的字） |
| B9 | 其他任何指令，包括 `npm run`、`npx --no-install`、`git status`、`git diff`，以及 `pipx run`、`uv run`、`docker run`、`curl`、`bunx`、`pnpm dlx`、`bash -c`、`node`、`python3`、帶路徑的指令 | 算 |
| B10 | 檔頭不存在、沒有結尾，或括號沒有配對 | 算（看不懂） |

縮小的原因（第 3 輪）：`git diff*` 會比對到 `git difftool`，`npm run --prefix *` 與 `npx --no-install -- *` 也有類似問題。這三類目前沒有任何 Skill 使用，所以改成算。要用時逐條列在核可紀錄並寫原因。

`antd` 的子指令清單依據：電腦上 `antd` 6.7.0 的 `--help` 與原始碼（`@ant-design/cli` 的 `dist/index.js`）。B4 的子指令只讀本機資料、掃描專案，或讀本機的 npm 設定。`antd` 每次執行另有每日一次的版本檢查，只讀 npm registry 的最新版本號，不下載、不執行，不影響判斷。

`migrate` 列在 B5 的原因：它的說明寫「optional auto-fix」，`--confirm` 的說明寫「Confirm auto-fix (required with --apply)」（`dist/index.js` 第 19684 行）。但是 6.7.0 的程式碼沒有讀取 `--confirm`，`--apply` 呼叫的 `formatApplyPrompt`（第 19550 行）只產生提示，沒有寫檔，`antd` 的 SKILL.md 第 123 行也寫「does not modify files」。所以查不到確定會改檔的依據。先列出，之後要縮小或拿掉時再改。

## 更新第三方 Skill 的步驟

1. 先把新增的檔放進 git 看得到的狀態：`git add -N .claude/skills/<名稱>`。沒有這一步，新增的檔不會出現在 `git diff`。
2. 看差異：`git diff HEAD -- .claude/skills/<名稱>`。修改、刪除、新增三種變動都看得到（用暫時的倉庫實測，測試「文件的更新步驟」每次都會重測）。每個變動的檔都要看過，新增的檔必須讀內容。特別看 `SKILL.md` 的檔頭，以及有 `` !` `` 的行。
3. 不要把新增的自動執行或預先核准的指令直接放行。能拿掉就拿掉。確實需要時，才在核可紀錄的 `commands` 逐條列出並寫原因。
4. 更新來源資訊：`sourceVersion` 寫新的 commit 或版本，`localChanges` 寫這次保留或重做的本機修改與原因。
5. 列出差異：執行 `npm run skills:approve`。不帶名稱時只印出哪些檔「改了」「多了」「少了」，不寫入，有差異時結束碼不是 0。確認印出的檔和第 2 步看過的差異相同。
6. 更新那幾個 Skill：執行 `npm run skills:approve -- <名稱>`。它先印出改了、多了、少了的檔，再重算那幾個 Skill 的 `files`。它不替人決定分類、來源與指令。
7. 執行 `npm run skills:check`（或 `npm run test:scripts`）確認通過，再 commit。核可紀錄的 diff 必須和 Skill 的 diff 在同一個 commit。
8. 新增一個 Skill 資料夾時，先在核可紀錄加一筆（`origin`、`basis`，第三方還要 `source`、`sourceVersion`、`localChanges`），再執行第 6 步補上 `files`。

PR 本文必須寫出：看過哪些檔的差異、`commands` 有沒有新增、來源版本從哪個變到哪個。

## 沒有檢查的範圍

下列情況這個檢查看不到，必須靠合併前的獨立審查。

- 自己寫的 Skill（`own`）不比對雜湊，但會掃描自動執行與預先核准的指令。自己寫的 Skill 核可過的自動執行區塊，核可紀錄只記第一行，區塊內容改了不會報。
- 把第三方 Skill 改標成自己寫的。檢查只看分類，不判斷分類對不對，必須靠審查 `basis`。
- 檔案的執行權限。雜湊只看內容。
- `.claude/agents/`、`.claude/commands/` 底下的檔。
- 子目錄裡的 `.claude/skills/`（例如 `packages/x/.claude/skills/`）。
- 外掛與使用者資料夾（`~/.claude/`）的 Skill。
- 被 `.gitignore` 排除的 Skill。它不在 git 內，CI 也看不到。
- 檢查程式、核可紀錄與測試本身可以在同一個 PR 一起被改。這和其他流程檢查相同，這份檢查程式沒有加進受保護檔案清單。

## 安裝工具的 `skills-lock.json` 雜湊

`skills-lock.json` 的 `computedHash` 由安裝工具（`skills`，#1222 用 1.12.2）算。算法讀自該版本的公開原始碼（`dist/_chunks/discovery.mjs` 的 `computeSkillFolderHash`），#1366 用 #1222 安裝當時的 22 個檔重算，結果和記錄的 `837ecde5…` 相同。

- 收集資料夾內所有檔，排除 `metadata.json` 與 `.git`、`__pycache__`、`__pypackages__`。
- 路徑用 `/`，依位元組排序。
- 依序送進 sha256：路徑、NUL、內容的位元組長度、NUL、內容。內容不含 NUL 位元組而且有 CRLF 時，先換成 LF。

`node scripts/hooks/skill-flow/skill-approval.mjs --installer-hash <名稱>` 用同一個算法印出現在資料夾的雜湊。它不能直接比對 `skills-lock.json`。本機修改過的 Skill 一定不同，例如 `shadcn` 的 `SKILL.md`。所以核可紀錄另存逐檔雜湊。`skills-lock.json` 的雜湊記在 `shadcn` 那一筆的 `upstreamTreeHash`，代表安裝當時的來源內容。
