import express from "express";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const rubric = JSON.parse(
  fs.readFileSync(path.join(__dirname, "public/data/rubric.json"), "utf-8")
);

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

// system prompt 依 part 動態組成，強迫模型只用官方量表評分並回傳結構化 JSON
function buildSystemPrompt(part) {
  const p = rubric[part];
  const levelText = p.levels
    .map((l) => `${l.score}分：${l.desc}`)
    .join("\n");

  return `你是 TOEIC Writing（多益寫作測驗）的專業閱卷官，嚴格依照 ETS 官方評分標準批改考生作答。

這一題屬於「${p.name}」，滿分 ${p.maxScorePerItem} 分，評分標準如下：
${levelText}

規則：
1. 只依照上述標準評分，不要用你自己的作文喜好加分或扣分。
2. 一定要給出整數分數（0 到 ${p.maxScorePerItem}）。
3. feedback 用繁體中文撰寫，先肯定優點，再總結扣分的主要原因（切題度、組織架構等整體性問題）。
4. errors 是一個陣列，把作答中每一個具體錯誤都列出來（文法、用字、拼字、標點、句子結構、指定字詞使用錯誤等）。每一項包含：
   - "original"：從考生作答中逐字擷取出有問題的片段（不要整句貼上，只擷取有錯誤的那幾個字/片語）
   - "issue"：用繁體中文具體解釋這裡錯在哪裡、違反什麼文法或用法規則
   - "correction"：正確的寫法
   如果作答完全正確、找不到任何錯誤，errors 給空陣列 []。若整句/整篇離題或空白等已經是 0 分，errors 可以只放一項說明整體問題即可，不用逐字挑錯。
5. 若作答是空白、非英文、抄寫題目、或完全離題，一律給 0 分。
6. 只能輸出 JSON，不要有任何其他文字、標記或前後綴。

輸出格式（務必是合法 JSON）：
{"score": 整數, "feedback": "整體評語", "errors": [{"original": "...", "issue": "...", "correction": "..."}]}`;
}

function buildUserPrompt(part, payload) {
  if (part === "part1") {
    return `圖片場景：${payload.sceneDescription}
考生必須使用的兩個指定字詞：「${payload.words[0]}」與「${payload.words[1]}」

考生作答句子：
"""
${payload.answer}
"""

請評分。`;
  }
  if (part === "part2") {
    return `原始信件主旨：${payload.subject}
原始信件內容：
"""
${payload.body}
"""

考生收到的作答指示：「${payload.instruction}」

考生的回覆內容：
"""
${payload.answer}
"""

請依照上述指示，判斷考生是否適當完成了指示要求的任務（例如指定的請求數量、說明或建議），並依評分標準評分。`;
  }
  // part3
  return `題目：
"""
${payload.prompt}
"""

考生的申論寫作內容：
"""
${payload.answer}
"""

請評分。`;
}

async function callGemini(system, user) {
  const apiKey = process.env.GEMINI_API_KEY;
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }),
    }
  );
  if (!response.ok) {
    const errText = await response.text();
    console.error("Gemini API error:", errText);
    throw new Error("grading_service_unavailable");
  }
  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "{}";
}

async function callAnthropic(system, user) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 500,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!response.ok) {
    const errText = await response.text();
    console.error("Anthropic API error:", errText);
    throw new Error("grading_service_unavailable");
  }
  const data = await response.json();
  return data.content?.[0]?.text?.trim() || "{}";
}

app.post("/api/grade", async (req, res) => {
  try {
    const { part, payload } = req.body;
    if (!["part1", "part2", "part3"].includes(part)) {
      return res.status(400).json({ error: "invalid part" });
    }
    if (!payload || typeof payload.answer !== "string") {
      return res.status(400).json({ error: "missing answer" });
    }

    if (!payload.answer.trim()) {
      return res.json({
        score: 0,
        maxScore: rubric[part].maxScorePerItem,
        feedback: "未作答（空白），依評分標準給 0 分。",
        errors: [],
      });
    }

    if (!process.env.GEMINI_API_KEY && !process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({
        error:
          "尚未設定 GEMINI_API_KEY 或 ANTHROPIC_API_KEY，請在 .env 檔案中設定後重新啟動伺服器（可參考 .env.example）。",
      });
    }

    const system = buildSystemPrompt(part);
    const user = buildUserPrompt(part, payload);

    let text;
    try {
      text = process.env.GEMINI_API_KEY
        ? await callGemini(system, user)
        : await callAnthropic(system, user);
    } catch (e) {
      return res.status(502).json({ error: "評分服務暫時無法使用，請稍後再試。" });
    }

    let parsed;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch (e) {
      console.error("Failed to parse grading response:", text);
      return res.status(502).json({ error: "評分結果解析失敗，請重新提交評分。" });
    }

    const maxScore = rubric[part].maxScorePerItem;
    const score = Math.max(0, Math.min(maxScore, Math.round(Number(parsed.score) || 0)));
    const errors = Array.isArray(parsed.errors)
      ? parsed.errors
          .filter((e) => e && typeof e === "object")
          .map((e) => ({
            original: String(e.original || ""),
            issue: String(e.issue || ""),
            correction: String(e.correction || ""),
          }))
      : [];

    res.json({
      score,
      maxScore,
      feedback: parsed.feedback || "（未提供評語）",
      errors,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "伺服器發生錯誤" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`TOEIC Writing 練習系統啟動: http://localhost:${PORT}`);
  if (!process.env.GEMINI_API_KEY && !process.env.ANTHROPIC_API_KEY) {
    console.warn("⚠️  尚未設定 GEMINI_API_KEY 或 ANTHROPIC_API_KEY，AI 評分功能將無法使用。請設定 .env 後重啟。");
  } else {
    console.log(`評分引擎: ${process.env.GEMINI_API_KEY ? "Google Gemini" : "Anthropic Claude"}`);
  }
});
