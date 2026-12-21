# 這個 repo 的 issue 規則

開票、查票、改票前讀這份。Issue 追蹤在 GitHub Issues（`champagne5722/rent-poc`），用 `gh` CLI 操作。操作方式照 `docs/agents/issue-tracker.md`（Matt 的原版，不放這個 repo 的規則）。這份從 `AGENTS.md` 的「Issue tracker」搬來。

- 文字與 commit 訊息中，issue 一律以 `#<n>` 稱呼。
- 在 clone 以外的目錄執行 `gh` 時，加 `-R champagne5722/rent-poc`。
- `MIL-<n>` 是 2026-12-01 之前的 Linear 編號。程式碼註解、ADR、handover 文件與 commit 裡的 `MIL-<n>` 不改寫。
- 還沒結案的舊票已搬到 GitHub，內文最上方寫「原 Linear 編號：MIL-<n>」。對照表在 `docs/agents/linear-to-github.md`，表裡沒有的編號是已結案的票。
- 新的 issue 一律開在 GitHub。查閱已結案的 Linear 票時，用 `.mcp.json` 的 `linear-rent-poc` 伺服器，工具是 `get_issue` 與 `list_comments`，只讀不寫。
- 上層票的子票滿 100 張（GitHub 上限）時，開中間上層票收後續的新票，內文寫原本的 Parent，並在原上層票留言連結。已有的子票不拆。前例是 #1233。
