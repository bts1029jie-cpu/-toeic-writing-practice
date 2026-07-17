import express from "express";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "15mb" }));
app.use(express.static(path.join(__dirname, "public")));

const rubric = JSON.parse(
  fs.readFileSync(path.join(__dirname, "public/data/rubric.json"), "utf-8")
);
const speakingRubric = JSON.parse(
  fs.readFileSync(path.join(__dirname, "public/data/speaking-rubric.json"), "utf-8")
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

async function callGemini(system, user, audio) {
  const apiKey = process.env.GEMINI_API_KEY;
  const parts = [{ text: user }];
  if (audio) parts.push({ inline_data: { mime_type: audio.mimeType, data: audio.base64 } });

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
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

// ---------- TOEIC Speaking 評分 ----------

function buildSpeakingSystemPrompt(part) {
  const p = speakingRubric[part];
  const levelText = p.levels.map((l) => `${l.score}分：${l.desc}`).join("\n");

  return `你是 TOEIC Speaking（多益口說測驗）的專業閱卷官，嚴格依照 ETS 官方評分標準評分考生的錄音回答。

這一題屬於「${p.name}」，滿分 ${p.maxScorePerItem} 分，評分標準如下：
${levelText}

規則：
1. 請先仔細聽附加的錄音檔，在心裡轉寫考生說的內容。
2. 只依照上述標準評分，兼顧發音、語調、文法、字彙、內容切題度與完整度（依題型而定）。
3. 一定要給出整數分數（0 到 ${p.maxScorePerItem}）。
4. transcript 欄位填入你聽到的內容逐字稿（英文）；如果幾乎沒有聲音或無法辨識，填入空字串。
5. feedback 用繁體中文撰寫，先肯定優點，再具體說明扣分原因（例如發音不清楚的字、語調單調、文法錯誤、內容不夠完整或切題等），並給 1-2 個具體改善建議。
6. errors 是一個陣列，列出具體問題點，每一項包含：
   - "original"：轉寫逐字稿中有問題的片段（若是發音問題，寫出你認為考生想說但發音不準確的詞）
   - "issue"：用繁體中文說明問題（發音、語調、文法、用字、內容等）
   - "correction"：建議的正確說法或改善方式
   完全正確或無法辨識內容時，errors 給空陣列 []。
7. 若沒有聲音、內容與非英文作答、或內容與題目完全無關，一律給 0 分。
8. 只能輸出 JSON，不要有任何其他文字、標記或前後綴。

輸出格式（務必是合法 JSON）：
{"score": 整數, "transcript": "考生說的內容逐字稿", "feedback": "整體評語", "errors": [{"original": "...", "issue": "...", "correction": "..."}]}`;
}

function buildSpeakingUserPrompt(part, payload) {
  if (part === "readAloud") {
    return `考生應該要朗讀以下英文短文：
"""
${payload.text}
"""

請聽附加的錄音，評估考生朗讀這段文字的表現。`;
  }
  if (part === "describePicture") {
    return `圖片場景：${payload.sceneDescription}

請聽附加的錄音，評估考生描述這張圖片的表現。`;
  }
  if (part === "respondQuestions" || part === "respondInfo") {
    let extra = "";
    if (part === "respondInfo") {
      extra = `\n參考資料內容：\n${payload.info}\n`;
    }
    return `情境設定：${payload.context}
${extra}
考生被問到的問題：「${payload.question}」

請聽附加的錄音，評估考生回答這個問題的表現${part === "respondInfo" ? "（包含是否有正確運用參考資料中的資訊）" : ""}。`;
  }
  // opinion
  return `題目：
"""
${payload.prompt}
"""

請聽附加的錄音，評估考生表達意見的表現。`;
}

app.post("/api/grade-speaking", async (req, res) => {
  try {
    const { part, payload } = req.body;
    if (!["readAloud", "describePicture", "respondQuestions", "respondInfo", "opinion"].includes(part)) {
      return res.status(400).json({ error: "invalid part" });
    }
    if (!payload || typeof payload.audioBase64 !== "string" || !payload.audioBase64) {
      return res.json({
        score: 0,
        maxScore: speakingRubric[part].maxScorePerItem,
        feedback: "未偵測到錄音，依評分標準給 0 分。",
        transcript: "",
        errors: [],
      });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: "口說評分需要 GEMINI_API_KEY（Gemini 才能聽音檔評分），請在 .env 中設定後重新啟動伺服器。",
      });
    }

    const system = buildSpeakingSystemPrompt(part);
    const user = buildSpeakingUserPrompt(part, payload);

    let text;
    try {
      text = await callGemini(system, user, {
        mimeType: payload.mimeType || "audio/webm",
        base64: payload.audioBase64,
      });
    } catch (e) {
      return res.status(502).json({ error: "評分服務暫時無法使用，請稍後再試。" });
    }

    let parsed;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      parsed = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch (e) {
      console.error("Failed to parse speaking grading response:", text);
      return res.status(502).json({ error: "評分結果解析失敗，請重新提交評分。" });
    }

    const maxScore = speakingRubric[part].maxScorePerItem;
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
      transcript: parsed.transcript || "",
      errors,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "伺服器發生錯誤" });
  }
});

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
