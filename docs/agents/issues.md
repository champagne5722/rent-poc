# 這個 repo 的 issue 規則

開票、查票、改票前讀這份。Issue 追蹤在 GitHub Issues（`champagne5722/rent-poc`），用 `gh` 操作。

- 文字與 commit 訊息中，issue 一律以 `#<n>` 稱呼。
- 在 clone 以外的目錄執行 `gh` 時，加 `-R champagne5722/rent-poc`。
- `MIL-<n>` 是 2026-12-01 之前的 Linear 編號。程式碼註解、ADR 與 commit 裡的 `MIL-<n>` 不改寫。
- 還沒結案的舊票已搬到 GitHub，內文最上方寫「原 Linear 編號：MIL-<n>」。對照表在 `docs/agents/linear-to-github.md`，表裡沒有的編號是已結案的票。
- 新的 issue 一律開在 GitHub。查閱已結案的 Linear 票時，用 `.mcp.json` 的 `linear-rent-poc` 伺服器，工具是 `get_issue` 與 `list_comments`，只讀不寫。
- 上層票的子票滿 100 張（GitHub 上限）時，開中間上層票收後續的新票，內文寫原本的 Parent，並在原上層票留言連結。已有的子票不拆。前例是 #1233。
- 這個 repo 是公開的：內文與留言不得放密碼、金鑰、token、email 與個資。
- Linear 舊票的內容不能當成現行的決定。現行的決定只在 GitHub 的票、`docs/adr/` 與 repo 內的文件。
- 票的狀態只看內文開頭的四行白板。`needs-triage`、`ready-for-agent`、`wayfinder:` 開頭等標籤是舊資料，不用再加；進度儀表板用它們辨認舊的規格票（`docs/agents/pm-dashboard.md`）。
