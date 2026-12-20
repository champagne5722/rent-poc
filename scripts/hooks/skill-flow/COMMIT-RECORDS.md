# commit 上的 skill 紀錄與放行紀錄（#310）

這份文件定義寫進 commit 的兩種紀錄。#311（CI 檢查）與 #312（`[skip-flow]` 統計）只讀這個格式。

## 寫入方式

`protected-gate.mjs` 是 PreToolUse hook（matcher 是 `Bash`）。它在 Claude Code 執行 `git commit` 之前，把 `--trailer` 參數插進指令。紀錄由程式產生，模型不手寫。hook 設定在 `.claude/settings.json`，跟著 repo 走，不需要每個人手動安裝，也不改 git 設定。

紀錄是 commit 訊息尾端的 git trailer。讀取方式：

```
git log --format='%H%n%(trailers:only,unfold)' <range>
```

## 三種 trailer

| key | 出現次數 | 值 |
| -- | -- | -- |
| `Skill-Flow-Record` | 每個經過 hook 的 commit 一次 | 格式版本，目前是 `v1` |
| `Skill-Loaded` | 這個對話載入過 skill 時一次 | 以 `, ` 分隔、已排序的 skill 名稱，名稱取自對照表的 `skills[].name` |
| `Skill-Flow-Pass` | 每個被放行的受保護檔案一次 | `<reason> <path>`，第一個空格前是原因，其餘是相對 repo 根的檔案路徑 |

範例：

```
Skill-Flow-Record: v1
Skill-Loaded: domain-modeling, implement
Skill-Flow-Pass: enforce-off docs/adr/0030-example.md
```

## 解讀規則

- skill 載入紀錄：`Skill-Loaded` 列出的 skill 都曾在寫這個 commit 的對話載入。受保護檔案的負責 skill 查對照表 `protectedFiles[].owner`。
- 放行紀錄：`Skill-Flow-Pass` 的每一行放行一個檔案。CI 看到某個受保護檔案有對應的放行行就通過，並列出該檔案。
- 沒有 `Skill-Flow-Record` 的 commit，代表檢查程式沒有跑（例如不是經過 Claude Code 建立）。CI 照常比對。

## `Skill-Flow-Pass` 的原因（reason）

| reason | 意義 | 寫入者 |
| -- | -- | -- |
| `enforce-off` | 總開關 `enforce` 是 `false`，受保護檔案有變動而負責的 skill 沒載入，本機只記錄不擋下 | #310 |
| `skip-flow` | 使用者在指令中寫 `[skip-flow]`，放行當次操作 | #312 |

reason 沒有空格，只用小寫英文與連字號。CI 可依 reason 決定是否接受 `enforce-off`。

## 不寫紀錄的情況

- 檢查自身出錯、逾時、讀不到對照表或 git 資料：放行，不改寫指令，在 `.claude/skill-flow-loads/errors.jsonl` 留一筆錯誤紀錄。commit 上沒有 trailer。
- 擋下的 commit 不會產生，也就沒有 trailer。擋下與警告事件寫在 `.claude/skill-flow-loads/<session_id>.decisions.jsonl`（`type` 是 `commit-gate`）。

## 本機沒有指令後檢查

依 #298 的實驗結果，本機只在 commit 前檢查。指令執行後的檢查不做。第二個檢查點是 CI（#311）。

## 讀取者

| 讀取者 | 讀什麼 | 判斷 |
| -- | -- | -- |
| `ci-protected-check.mjs`（#311） | `Skill-Flow-Record`、`Skill-Loaded`、`Skill-Flow-Pass` | 受保護檔案有載入紀錄或放行紀錄 |
| `ci-commit-records.mjs`（#1110，工作 `skill-flow-commit-records`） | `Skill-Flow-Record` | `BASE_SHA..HEAD_SHA` 的每個非合併 commit 必須有這個 trailer |

`ci-commit-records.mjs` 沿用 `ci-protected-check.mjs` 的 `parseTrailers`。沒有 `Skill-Flow-Record` 的 commit 一律記為不合格並列出，結束碼 1，工作失敗（擋下，依據 #1110 留言 7886755363）。全部都有時結束碼 0；檢查自身出錯時結束碼 1。工作不是 `dev` 的必要檢查，分支保護不變。

「不寫紀錄的情況」裡 hook 出錯、逾時而沒有寫 trailer 的 commit，也會被列出。CI 看不出沒有 trailer 的原因，所以輸出只寫「沒有 Skill-Flow-Record」。要查原因，到本機的 `.claude/skill-flow-loads/errors.jsonl` 找那次 commit 的錯誤紀錄。
