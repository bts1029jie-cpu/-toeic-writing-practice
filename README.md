# TOEIC Writing 模擬測驗系統

比照官方 TOEIC Writing 測驗架構的練習網站，全程計時、時間到自動鎖定並強制進入下一部分（不可暫停、不可延長），並用 Claude API 依官方評分標準即時給分＋評語。

## 架構

- Part 1　看圖造句：5 題，共 8 分鐘，每題 0-3 分
- Part 2　回覆郵件：2 題，每題 10 分鐘，每題 0-4 分
- Part 3　申論寫作：1 題，30 分鐘，0-5 分

評分標準定義在 `public/data/rubric.json`，題庫在 `public/data/questions.json`（每次開始測驗會隨機抽題）。

## 使用方式

```bash
cd toeic-writing-practice
npm install
cp .env.example .env
# 編輯 .env，填入你的 ANTHROPIC_API_KEY
npm start
```

打開 http://localhost:3000 開始測驗。

## 沒有 API key 怎麼辦？

不設定 `ANTHROPIC_API_KEY` 一樣可以做完整場計時測驗，但送出後評分會顯示錯誤訊息。設定好 key 後重新啟動伺服器（`npm start`）即可恢復即時 AI 評分。

## 加題目

編輯 `public/data/questions.json`：
- `pictures`：新增 `{ id, scene, words }`，`scene` 需對應 `public/scenes.js` 裡 `SCENES` 的 key（或自行新增一個場景）
- `emails`：新增 `{ id, subject, from, body, requirements }`（`requirements` 固定 3 項）
- `essays`：新增 `{ id, prompt }`
