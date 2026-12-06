# 評估題：格式與執行方式

規格是 #298，這份文件對應 #316。`eval-runner.mjs` 只比對標註的答案與選擇紀錄，算出選對的比率。它不產生選擇紀錄。

## 題目不放在這個 repo

這個 repo 是公開的。真實的題目必須放在 repo 外。題目由主控起草，放在 `${XDG_DATA_HOME:-$HOME/.local/share}/rent-poc/skill-eval`（位置也寫在 `docs/agents/environment.md`），使用者得增修。repo 內只有程式與這份格式說明。程式不寫死題目檔的位置，由參數或環境變數指定。

## 題目檔格式

題目檔是 JSON。頂層有 `questions` 清單，每一題有三個欄位：

| 欄位 | 內容 |
|---|---|
| `id` | 題目編號，字串，題目檔內不重複。 |
| `request` | 使用者的需求原文。程式不讀它，只給扮主控的子代理看。 |
| `required` | 這個需求必須用的 skill 名稱，字串清單，至少一個。名稱用 `skill-map.json` 的 `name`。 |

範例（假題目）：

```json
{
  "questions": [
    {
      "id": "sample-01",
      "request": "假需求：幫我把假的報表頁寫成規格。",
      "required": ["to-spec"]
    }
  ]
}
```

題目有 20 到 30 則真實需求，加兩個已知失敗案例：手冊改版由主控寫自己的計畫檔，沒有走 `to-spec` 與 `to-tickets`；UX 線用 `wayfinder` 找完路後，直接手寫實作票。

## 選擇紀錄格式

選擇紀錄是 JSON 物件。鍵是題目編號，值是它選的 skill 名稱（字串清單，只選一個時可寫成字串）：

```json
{ "sample-01": ["to-spec"] }
```

- 選擇紀錄由一個子代理扮主控產生。它對每一題只輸出它選的 skill 名稱，不輸出理由、不輸出步驟。
- 扮主控的子代理只能看到 `request` 與對照表，不能看到 `required`。

## 判定規則

- 一題選對，指選的 skill 集合與 `required` 完全相同。少選或多選都算錯。
- 紀錄缺某題，該題算錯，並標示「缺紀錄」。比率的分母永遠是題目總數。
- 紀錄裡有題目檔沒有的編號時，列在報告最後，不影響比率。

## 執行方式

```bash
node scripts/hooks/skill-flow/eval-runner.mjs --questions <題目檔> --choices <選擇紀錄>
```

也能用環境變數 `SKILL_FLOW_EVAL_QUESTIONS` 與 `SKILL_FLOW_EVAL_CHOICES` 指定檔案。加 `--json` 輸出 JSON。檔案讀不到或格式錯誤時，結束碼是 2。

輸出是選對的比率與選錯的題目清單。每個錯題列出必須用的 skill、實際選的 skill、缺少與多選的項目。

## 手動執行的時機

只在下列兩種情況手動執行：

- 對照表（`skill-map.json`）改動之後。
- mattpocock-skills 外掛升版之後。

評估不接進 CI，也不掛在任何 hook。`npm run test:scripts` 只測程式本身，用的是假題目與暫存目錄，不會讀到真實題目。
