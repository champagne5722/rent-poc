# Claude Code 能用程式強制什麼（2026-12-05 查官方文件）

結論：Claude Code 的 hook 能在多數生命週期事件上用退出碼或 JSON 擋下動作，並把原因回傳給代理。文件沒有提供能強制代理照固定步驟順序執行的機制。最接近的是 Workflow 工具（由腳本決定順序）。權限規則與 hook 都由 Claude Code 執行，代理無法直接改寫，但兩者覆蓋範圍不同。以下每題都附官方網址；文件沒寫的地方標為「查不到」。

主要參考頁面：
- Hooks 參考：https://code.claude.com/docs/en/hooks.md
- Hooks 指南：https://code.claude.com/docs/en/hooks-guide.md
- 權限：https://code.claude.com/docs/en/permissions.md
- 權限模式（含 plan mode、auto mode）：https://code.claude.com/docs/en/permission-modes.md
- Skills：https://code.claude.com/docs/en/skills.md
- 上下文視窗與壓縮：https://code.claude.com/docs/en/context-window.md
- 子代理：https://code.claude.com/docs/en/sub-agents.md
- Workflow（動態工作流程）：https://code.claude.com/docs/en/workflows.md
- 輸出風格：https://code.claude.com/docs/en/output-styles.md

---

**1. hook 事件與能否擋下**

文件的事件表共 33 個。「能擋下」指該事件的 hook 能阻止動作（來源：hooks.md 的事件表與退出碼說明）。

| 事件 | 能否擋下 | 擋下時的效果 |
|---|---|---|
| SessionStart | 否 | 只把 stderr 顯示給使用者 |
| Setup | 否 | 忽略 |
| UserPromptSubmit | 是 | 擋下該提示 |
| UserPromptExpansion | 是 | 擋下指令展開 |
| PreSkillShellCommand | 是 | 擋下 skill 內嵌的 shell 指令，skill 仍載入但沒有該輸出 |
| PreToolUse | 是 | 擋下工具呼叫，原因回傳給 Claude |
| PermissionRequest | 否 | 退出碼 2 不被當成決定，改用 `decision` 物件拒絕 |
| PermissionDenied | 否 | 忽略；`retry: true` 可告訴模型可以重試 |
| PostToolUse | 否 | 工具已執行；stderr 給 Claude，或用頂層 `decision: "block"` 加 `reason` |
| PostToolUseFailure | 否 | 同 PostToolUse |
| PostToolBatch | 是 | 在下一次模型呼叫前停止 agentic loop |
| Notification | 否 | 忽略 |
| MessageDisplay | 否 | 顯示原文 |
| SubagentStart | 否 | 只把 stderr 顯示給使用者 |
| SubagentStop | 是 | 子代理不會停止 |
| TaskCreated | 是 | 回復建立 |
| TaskCompleted | 是 | 任務不會被標記完成 |
| Stop | 是 | 阻止停止，對話繼續 |
| StopFailure | 否 | 忽略（terminalSequence 除外） |
| TeammateIdle | 是 | 隊友繼續工作 |
| InstructionsLoaded | 否 | 忽略 |
| ConfigChange | 是 | 擋下重新載入（policy_settings 除外） |
| CwdChanged | 否 | 只把 stderr 顯示給使用者 |
| DirectoryAdded | 否 | 寫入除錯紀錄 |
| FileChanged | 否 | 只把 stderr 顯示給使用者 |
| WorktreeCreate | 是 | 任何非零退出碼都會使建立失敗 |
| WorktreeRemove | 是 | 目錄仍存在時，非零退出碼使移除失敗 |
| PreCompact | 是 | 擋下壓縮；stdout 會成為壓縮摘要的指示 |
| PostCompact | 否 | 只把 stderr 顯示給使用者 |
| PreModelSwitch | 是 | 擋下模型切換 |
| PostModelSwitch | 否 | 切換已完成 |
| Elicitation | 是 | 拒絕該請求 |
| ElicitationResult | 是 | 回應改為拒絕 |
| SessionEnd | 否 | 只把 stderr 顯示給使用者 |

擋下的回饋方式：
- 退出碼 2：多數事件會把 stderr 當成回饋給 Claude；SessionStart 等事件只顯示給使用者（hooks.md 退出碼說明）。
- PreToolUse 用 JSON 拒絕時：`permissionDecisionReason` 會回傳給 Claude（hooks-guide.md）。
- 查不到：文件沒有逐事件說明被擋下後，代理收到的確切訊息格式。

---

**2. PreToolUse 的 matcher 與 MCP 工具**

能比對。MCP 工具名稱為 `mcp__<server>__<tool>`，例如 `mcp__memory__.*` 比對 memory 伺服器的所有工具，`mcp__.*__write.*` 比對所有伺服器中以 write 開頭的工具（hooks.md 的 Matchers 與 MCP tools 段落）。

注意事項：
- 只寫 `mcp__memory` 不會比對任何工具，因為它被當成完全相符的字串。
- 外掛附帶的伺服器名稱是 `mcp__plugin_<plugin>_<server>__<tool>`。
- 用一個 matcher 比對所有工具：`"*"`、空字串，或省略 matcher 都可以。
- 含有 `|` 等字元以外的字元時，matcher 會被當成 JavaScript 正規表示式，例如 `Edit.*` 也會比對 `NotebookEdit`，要完整比對請寫 `^Edit$`。

---

**3. hook 類型（含模型判斷）**

hook 有五種類型（hooks.md、hooks-guide.md）：`command`、`http`、`mcp_tool`、`prompt`、`agent`。

- `prompt`：單回合的模型判斷。欄位有 `prompt`（用 `$ARGUMENTS` 代入 JSON 輸入）與可選的 `model`。回傳 JSON `{"ok": true}` 或 `{"ok": false, "reason": "..."}`。`ok: true` 時 Claude Code 照常處理，權限提示仍會出現。預設逾時 30 秒。
- `agent`：實驗功能，行為與設定可能改變。會派出一個子代理，能用 Read、Grep、Glob 等工具驗證後再回傳同樣的 `ok`/`reason` 格式，最多 50 次工具呼叫回合。預設逾時 60 秒（UserPromptSubmit 為 30 秒）。
- 可用事件：文件的範例與說明涵蓋 Stop、PreToolUse、PostToolUse、PostToolBatch、UserPromptSubmit、UserPromptExpansion。完整清單查不到。
- `ok: false` 的行為：PreToolUse 預設結束回合並把 reason 顯示為警告；加上 `continueOnBlock: true` 則把 reason 當成工具錯誤回傳給 Claude。Stop 的 `ok: false` 會讓 Claude 繼續工作（hooks-guide.md 的 Stop 範例）。agent hook 沒有 `continueOnBlock` 欄位。
- 費用與延遲：每次都是模型呼叫。同一事件有超過 12 個 prompt/agent hook 時，會同時跑 12 個，其餘排隊。文件沒有公布每次呼叫的費用，查不到。
- 限制：文件建議可由 JSON 判斷時用 prompt，需要檢查實際檔案狀態時用 agent。要求硬性規則時，文件建議用 command hook 或權限系統。

---

**4. UserPromptSubmit**

- 能擋下：退出碼 2，或頂層 `decision: "block"`。
- 能加上內容：stdout 在退出碼 0 時會加到 Claude 的上下文；也可用 `hookSpecificOutput.additionalContext`，這個欄位要放在 `hookSpecificOutput` 內，放在頂層會被靜默忽略。字串上限 10,000 字元。
- 能讀到全文：能。輸入 JSON 有 `prompt` 欄位，內容是提交的文字（hooks-guide.md）。
- 文件沒有說明被擋下的提示在畫面上的完整呈現方式，查不到。

---

**5. Stop hook 與無限迴圈**

能阻止代理結束回合，並讓它繼續工作。方法是頂層 `decision: "block"` 加 `reason`，或退出碼 2（hooks.md 事件表與 hooks-guide.md）。

防無限迴圈的機制：
- 輸入欄位 `stop_hook_active`。hook 應檢查它，為 `true` 時提早結束（hooks-guide.md 的範例用 `jq` 讀取）。
- 連續擋下 8 次且中間沒有任何工具呼叫時，Claude Code 會覆寫 Stop hook，並以警告結束回合。上限可用環境變數 `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 調整。

---

**6. 壓縮（compact）後的 SessionStart 與 PreCompact/PostCompact**

- SessionStart 會在壓縮後觸發。`source` 有 `startup`、`resume`、`clear`、`compact`、`fork` 五種，`compact` 是正式來源，對應自動與手動壓縮（context-window.md、hooks-guide.md）。
- 在 SessionStart 的 `compact` matcher 中，用 `hookSpecificOutput.additionalContext` 可以把內容重新注入壓縮後的上下文。hooks-guide.md 有「Re-inject context after compaction」的範例。
- PreCompact：matcher 為 `manual`、`auto`，可以擋下壓縮。
- PostCompact：matcher 為 `manual`、`auto`，不能擋下，文件標示為只有副作用（stderr 給使用者）。文件沒有說明它能否注入內容，所以應使用 SessionStart 的 `compact` 來注入內容。PostCompact 的輸入欄位查不到。
- 壓縮後會保留的內容（context-window.md「What survives compaction」）：專案根目錄的 CLAUDE.md、沒有 `paths:` 的規則、auto memory、Skill 內容（每個 skill 上限 5,000 tokens，總計上限 25,000 tokens，超出時最舊的先丟掉）、最近修改的最多五個檔案。不會保留的是路徑限定規則與子目錄 CLAUDE.md，它們要等代理讀取對應檔案時才重新載入。hook 先前加入的上下文會被摘要掉。

---

**7. transcript_path、permission_mode 與已載入的 skill**

- `transcript_path`：是所有事件的共同輸入欄位。文件提醒它可能落後於記憶體中的對話，因此 Stop 與 SubagentStop 應改用 `last_assistant_message`（hooks.md 的 Common input fields）。
- `permission_mode`：也是共同欄位，值有 `default`、`plan`、`acceptEdits`、`auto`、`dontAsk`、`bypassPermissions`。手動模式會以 `default` 出現。
- 對話中已載入的 skill：文件沒有提供可供 hook 查詢的欄位，也沒有記錄已載入 skill 的 session 紀錄，查不到。可以用的方式有：`/skills` 列出可用 skill，`/context` 顯示上下文，`/status` 列出 allowed-tools 被忽略的 skill（skills.md）。
- 文件沒有 `Skill` matcher 的說明，因此無法確認 PreToolUse 能否直接比對 skill 載入。另有 `PreSkillShellCommand` 事件，只針對 skill 內嵌的 shell 指令。

---

**8. 子代理與 Workflow 中的代理**

- 子代理（Agent 工具）：會觸發同樣的 hook。設定檔、受管理政策、外掛的工具事件 hook（PreToolUse、PostToolUse 等）都會在子代理內執行，並帶有 `agent_id` 與 `agent_type`。子代理 frontmatter 的 hook 只在該子代理執行時有效。外掛提供的子代理不能定義 `hooks`、`mcpServers`、`permissionMode` 三個欄位（sub-agents.md）。
- Workflow 工具：文件說明 Workflow 內的代理工具呼叫會經過相同的權限檢查與沙箱（workflows.md）。Workflow 呼叫本身會經過 PreToolUse（permissions.md 說明 PreToolUse 可以回傳 `"allow"` 來啟動 Workflow）。但文件沒有明確寫出 Workflow 內每個 `agent()` 是否都會觸發 hook，這點查不到，建議實測。

---

**9. 讓代理照固定順序做事的官方方式**

文件沒有提供「強制步驟順序」的內建機制。各種方式保證的範圍如下：

- Workflow（workflows.md）
  - 保證：順序由 JavaScript 腳本決定（`agent()`、`pipeline()`、`parallel()`），中間結果存在腳本變數中，不佔用 Claude 的上下文。執行中斷後可以依已儲存的結果續跑。有併發上限（預設 16）與每次執行最多 1,000 次 `agent()` 的限制。
  - 不保證：每個代理內部的行為。執行中途不能要求使用者輸入（只有代理的權限提示會暫停）。腳本本身不能直接存取檔案或 shell。需要權限時，`claude -p` 或 Agent SDK 必須另外設定允許規則。
- Skill（skills.md）
  - 保證：內容會以一則訊息留在對話中，之後的回合不會重新讀取，壓縮後會重新附加（有上限）。
  - 不保證：步驟執行順序，這只是給模型的指示。
- Plan mode（permission-modes.md）
  - 保證：在 plan 模式下，編輯會被阻擋，直到使用者核准計畫。權限規則在 `-p` 與 Agent SDK 中仍然生效。
  - 不保證：步驟順序。在有 bypass 權限可用的互動式終端機中，plan 模式的阻擋可能被繞過，文件明確警告不要依賴它。
- 輸出風格（output-styles.md）
  - 保證：無。文件明確寫道它是給模型的指示，「doesn't guarantee that something always happens or never happens」。
- 工具限制（sub-agents.md 的 tools 與 disallowedTools）
  - 保證：限制可用工具。
  - 不保證：順序。文件說明順序只能靠提示詞達成。
- Hooks（hooks.md）
  - 保證：在指定的生命週期事件一定會執行，例如 PreToolUse 可以擋下不合規的工具呼叫，Stop 可以阻止結束回合。
  - 不保證：內建的狀態機。若要用 hook 強制順序，需要自己寫腳本記錄狀態（例如寫入檔案），再由 PreToolUse 判斷是否放行。文件沒有提供這類範例。

---

**10. permissions 與 hook 的比較**

權限規則可以禁止工具與路徑寫入。
- 規則評估順序：deny、ask、allow，第一個符合的規則決定結果，deny 優先於 allow。
- 寫入路徑：`Edit(path)` 的 deny 規則適用於所有內建的編輯工具。在 Bash 中，對重定向（`>`、`>>`）與 `tee` 的目標也會檢查。Read deny 會盡力套用到 Grep、Glob（permissions.md 的 Read and Edit 段落）。
- 路徑語法使用 gitignore 格式，例如 `Edit(/src/**/*.ts)`、`Read(./.env)`。
- 範圍：deny 規則來自任何層級都會生效。使用者層級的 deny 會擋住專案層級的 allow。受管理設定（managed settings）的規則不能被使用者或專案設定覆寫。
- 文件的原話：「Permission rules are enforced by Claude Code, not by the model.」

hook 與權限規則的比較：
- hook 的 `"deny"` 在所有權限模式下都有效，包括 `bypassPermissions` 與 `dontAsk`。PreToolUse hook 在權限模式檢查之前執行（hooks-guide.md 與 permissions.md）。
- hook 的 `"allow"` 不能繞過權限規則中的 deny 或 ask。
- hook 的退出碼 2 會在權限規則評估之前擋下呼叫。
- hook 的覆蓋範圍取決於 matcher，且只對有比對到的工具生效。Bash 寫檔不一定會被 Edit 的 matcher 攔截。文件建議若要做到硬性保證，應使用權限系統而非 hook，因為 hook 的 `if` 條件是盡力比對。
- 有一個漏洞：使用者設定中的 `disableAllHooks` 可以關閉 hook，但專案設定可以把它改回來（permissions.md 提到用 `--settings '{"disableAllHooks": true}'`）。受管理設定的 hook 與 deny 規則沒有這個問題。

比較結論：文件沒有比較兩者誰更難繞過。依文件內容：
- 路徑級的寫入禁止，用受管理設定的 `deny` 規則最穩，因為它宣告式、能覆寫使用者與專案設定，而且覆蓋內建的編輯工具與 Bash 重定向。
- 需要依內容做判斷（例如 SQL 寫入、特定指令、檔案狀態），用 PreToolUse hook，且放在受管理設定中。
- 兩者都由 Claude Code 執行，代理無法透過改寫提示詞或 CLAUDE.md 繞過。但代理可以透過未被 matcher 涵蓋的工具（例如 Bash 寫檔）繞過 hook，因此 hook 的 matcher 要涵蓋 Bash。
