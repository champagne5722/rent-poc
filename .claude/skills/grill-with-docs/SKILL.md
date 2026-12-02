---
name: grill-with-docs
description: 包裝 skill。定案時同步寫 GLOSSARY.md 與 ADR 的逐題追問。載入後讀 mattpocock-skills 外掛的 grill-with-docs 原檔，在主對話內照原檔做。
---

# grill-with-docs（包裝）

這個檔案只指向外掛的原檔。做法全部在原檔裡。原檔位置樣式：

`~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/grill-with-docs/SKILL.md`

執行者是主對話。位置樣式的唯一來源是 `scripts/hooks/skill-flow/skill-map.json`。

## 步驟

1. 用 Glob 展開上面的位置樣式。有多個版本時選版本號最新的一份。
2. 用 Read 讀原檔全文，照全文做。
3. Glob 找不到檔案時，必須停下，回報使用者外掛可能沒有安裝或位置變了。不得假裝有內容，不得憑記憶做。
