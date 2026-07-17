// ---------- TOEIC Speaking 模擬測驗 ----------
// 依賴 app.js 已定義的共用工具：$、esc、Timer、showScreen

let SQ = null; // speaking-questions.json
let SRUBRIC = null; // speaking-rubric.json
let SPICTURES = null; // pictures from questions.json (reused for Part 2 describe-picture)
let micStream = null;

const speakingState = {
  examActive: false,
  picked: null,
  results: [], // { part, label, maxScore, ...gradeResult }
};

window.addEventListener("beforeunload", (e) => {
  if (speakingState.examActive) {
    e.preventDefault();
    e.returnValue = "";
  }
});

function pickMimeType() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

function recordFor(seconds) {
  return new Promise((resolve) => {
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(micStream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
      if (blob.size === 0) {
        resolve({ audioBase64: "", mimeType: blob.type || "audio/webm" });
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        const audioBase64 = String(reader.result).split(",")[1] || "";
        resolve({ audioBase64, mimeType: blob.type || "audio/webm" });
      };
      reader.readAsDataURL(blob);
    };
    recorder.start();
    setTimeout(() => {
      if (recorder.state !== "inactive") recorder.stop();
    }, seconds * 1000);
  });
}

function phaseTimer(seconds, onExpire) {
  const clock = $("#speak-phase-clock");
  const box = $("#speak-phase-box");
  return new Timer(
    seconds,
    (remaining) => {
      clock.textContent = fmtTime(remaining);
      box.classList.toggle("warning", remaining <= 5 && remaining > 0);
    },
    onExpire
  );
}

// 跑一個「準備時間 -> 錄音作答時間」的小題，回傳 {base64, mimeType}
function runSpeakStep({ title, directions, contentHtml, prepSec, speakSec }) {
  return new Promise((resolve) => {
    $("#speak-title").textContent = title;
    $("#speak-directions").innerHTML = directions;
    $("#speak-content").innerHTML = contentHtml;
    $("#recording-indicator").classList.add("hidden");
    $("#speak-phase-label").textContent = "準備時間 Preparation Time";
    showScreen("#screen-speak");

    phaseTimer(prepSec, async () => {
      $("#speak-phase-label").textContent = "作答時間 Response Time";
      $("#recording-indicator").classList.remove("hidden");
      const recordingPromise = recordFor(speakSec);
      phaseTimer(speakSec, () => {});
      const result = await recordingPromise;
      $("#recording-indicator").classList.add("hidden");
      resolve(result);
    });
  });
}

// 純閱讀階段（Part 4 開頭 45 秒讀資料），不錄音
function runReadPhase({ title, directions, contentHtml, seconds }) {
  return new Promise((resolve) => {
    $("#speak-title").textContent = title;
    $("#speak-directions").innerHTML = directions;
    $("#speak-content").innerHTML = contentHtml;
    $("#recording-indicator").classList.add("hidden");
    $("#speak-phase-label").textContent = "閱讀時間 Reading Time";
    showScreen("#screen-speak");
    phaseTimer(seconds, resolve);
  });
}

function pickSpeakingQuestions() {
  return {
    readAloud: shuffle(SQ.readAloud).slice(0, 2),
    pictures: shuffle(SPICTURES).slice(0, 2),
    questionSet: shuffle(SQ.questionSets)[0],
    infoSet: shuffle(SQ.infoSets)[0],
    opinion: shuffle(SQ.opinions)[0],
  };
}

async function gradeSpeakingItem(part, payload, label) {
  const maxScore = SRUBRIC[part].maxScorePerItem;
  if (!payload.audioBase64) {
    return { part, label, score: 0, maxScore, feedback: "未偵測到錄音，依評分標準給 0 分。", transcript: "", errors: [] };
  }
  try {
    const res = await fetch("/api/grade-speaking", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ part, payload }),
    });
    const data = await res.json();
    if (!res.ok) {
      return { part, label, score: 0, maxScore, feedback: `評分失敗：${data.error || "未知錯誤"}`, transcript: "", errors: [] };
    }
    return { part, label, ...data };
  } catch (err) {
    return { part, label, score: 0, maxScore, feedback: `評分失敗：${err.message}`, transcript: "", errors: [] };
  }
}

async function runSpeakingExam() {
  speakingState.examActive = true;
  speakingState.picked = pickSpeakingQuestions();
  const p = speakingState.picked;
  const recordings = [];

  // Part 1: 朗讀短文
  for (let i = 0; i < p.readAloud.length; i++) {
    const item = p.readAloud[i];
    const rec = await runSpeakStep({
      title: `Part 1　朗讀短文　（第 ${i + 1} / 2 題）`,
      directions: "<strong>Directions:</strong> In this part of the test, you will read aloud the text on the screen. You will have 45 seconds to prepare. Then you will have 45 seconds to read the text aloud.",
      contentHtml: `<p class="passage-text">${esc(item.text)}</p>`,
      prepSec: SRUBRIC.readAloud.prepSec,
      speakSec: SRUBRIC.readAloud.speakSec,
    });
    recordings.push({ part: "readAloud", label: `Part 1 - 第 ${i + 1} 題`, payload: { text: item.text, ...rec } });
  }

  // Part 2: 看圖敘述
  for (let i = 0; i < p.pictures.length; i++) {
    const pic = p.pictures[i];
    const rec = await runSpeakStep({
      title: `Part 2　看圖敘述　（第 ${i + 1} / 2 題）`,
      directions: "<strong>Directions:</strong> In this part of the test, you will describe the picture on your screen in as much detail as you can. You will have 45 seconds to prepare your response. Then you will have 30 seconds to speak about the picture.",
      contentHtml: `<div class="scene-box"><img src="images/${pic.scene}.jpg" alt="題目情境圖片"></div>`,
      prepSec: SRUBRIC.describePicture.prepSec,
      speakSec: SRUBRIC.describePicture.speakSec,
    });
    recordings.push({ part: "describePicture", label: `Part 2 - 第 ${i + 1} 題`, payload: { sceneDescription: pic.desc, ...rec } });
  }

  // Part 3: 回答問題
  const qs = p.questionSet;
  for (let i = 0; i < qs.questions.length; i++) {
    const rec = await runSpeakStep({
      title: `Part 3　回答問題　（第 ${i + 1} / 3 題）`,
      directions: i === 0
        ? `<strong>Directions:</strong> In this part of the test, you will answer three questions. You will have three seconds to prepare after you hear each question.<br><br><em>${esc(qs.context)}</em>`
        : `<em>${esc(qs.context)}</em>`,
      contentHtml: `<p class="speak-question">Question ${i + 5}: ${esc(qs.questions[i])}</p>`,
      prepSec: SRUBRIC.respondQuestions.prepSec,
      speakSec: SRUBRIC.respondQuestions.speakSecList[i],
    });
    recordings.push({
      part: "respondQuestions",
      label: `Part 3 - 第 ${i + 1} 題`,
      payload: { context: qs.context, question: qs.questions[i], ...rec },
    });
  }

  // Part 4: 依資訊回答問題
  const infoSet = p.infoSet;
  const infoHtml = `
    <div class="info-sheet">
      <h4>${esc(infoSet.title)}</h4>
      <ul>${infoSet.info.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>
    </div>`;
  await runReadPhase({
    title: "Part 4　依資訊回答問題　（先閱讀資料）",
    directions: `<strong>Directions:</strong> You will have 45 seconds to read the information below before the questions begin.<br><br><em>${esc(infoSet.context)}</em>`,
    contentHtml: infoHtml,
    seconds: SRUBRIC.respondInfo.readSec,
  });
  for (let i = 0; i < infoSet.questions.length; i++) {
    const rec = await runSpeakStep({
      title: `Part 4　依資訊回答問題　（第 ${i + 1} / 3 題）`,
      directions: `<em>${esc(infoSet.context)}</em>` + infoHtml,
      contentHtml: `<p class="speak-question">Question ${i + 8}: ${esc(infoSet.questions[i])}</p>`,
      prepSec: SRUBRIC.respondInfo.prepSec,
      speakSec: SRUBRIC.respondInfo.speakSecList[i],
    });
    recordings.push({
      part: "respondInfo",
      label: `Part 4 - 第 ${i + 1} 題`,
      payload: { context: infoSet.context, info: infoSet.info.join("\n"), question: infoSet.questions[i], ...rec },
    });
  }

  // Part 5: 表達意見
  const op = p.opinion;
  const rec5 = await runSpeakStep({
    title: "Part 5　表達意見",
    directions: "<strong>Directions:</strong> In this part of the test, you will give your opinion about a specific topic. Be sure to say as much as you can in the time allowed. You will have 45 seconds to prepare. Then you will have 60 seconds to speak.",
    contentHtml: `<p class="speak-question">${esc(op.prompt)}</p>`,
    prepSec: SRUBRIC.opinion.prepSec,
    speakSec: SRUBRIC.opinion.speakSec,
  });
  recordings.push({ part: "opinion", label: "Part 5 - 表達意見", payload: { prompt: op.prompt, ...rec5 } });

  // 評分
  speakingState.examActive = false;
  showScreen("#screen-speaking-grading");
  const results = [];
  for (let i = 0; i < recordings.length; i++) {
    $("#speaking-grading-status").textContent = `評分中... (${i + 1}/${recordings.length})`;
    const { part, label, payload } = recordings[i];
    const r = await gradeSpeakingItem(part, payload, label);
    results.push(r);
  }
  speakingState.results = results;
  showSpeakingResults();
}

function showSpeakingResults() {
  const all = speakingState.results;
  const rawTotal = all.reduce((s, r) => s + r.score, 0);
  const maxTotal = all.reduce((s, r) => s + r.maxScore, 0);

  $("#speaking-result-summary").innerHTML = `
    <div class="score-tile"><div class="num">${rawTotal} / ${maxTotal}</div><div class="lbl">原始總分</div></div>
  `;

  $("#speaking-result-detail").innerHTML =
    all
      .map((r) => {
        const errors = Array.isArray(r.errors) ? r.errors : [];
        const errorsHtml = errors.length
          ? `<div class="error-list">
              ${errors
                .map(
                  (e) => `
                <div class="error-item">
                  ${e.original ? `<div class="error-original">「${esc(e.original)}」</div>` : ""}
                  ${e.issue ? `<div class="error-issue">${esc(e.issue)}</div>` : ""}
                  ${e.correction ? `<div class="error-correction">建議改成：${esc(e.correction)}</div>` : ""}
                </div>`
                )
                .join("")}
            </div>`
          : r.score >= r.maxScore
          ? `<div class="error-list-empty">沒有發現明顯問題，這題答得很好。</div>`
          : "";
        return `
        <div class="result-item">
          <div class="row1">
            <h4>${r.label}</h4>
            <span class="score-badge">${r.score} / ${r.maxScore}</span>
          </div>
          ${r.transcript ? `<div class="transcript-box"><strong>錄音逐字稿：</strong>${esc(r.transcript)}</div>` : ""}
          <div class="feedback">${esc(r.feedback)}</div>
          ${errorsHtml}
        </div>`;
      })
      .join("") + `<p class="scale-note">${SRUBRIC.scaleNote}</p>`;

  showScreen("#screen-speaking-result");
}

async function startSpeakingExam() {
  const errBox = $("#mic-error");
  errBox.classList.add("hidden");
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    errBox.textContent = "無法取得麥克風權限，請允許瀏覽器使用麥克風後再試一次。";
    errBox.classList.remove("hidden");
    return;
  }
  runSpeakingExam();
}

async function initSpeaking() {
  const [sq, sr, q] = await Promise.all([
    fetch("data/speaking-questions.json").then((res) => res.json()),
    fetch("data/speaking-rubric.json").then((res) => res.json()),
    fetch("data/questions.json").then((res) => res.json()),
  ]);
  SQ = sq;
  SRUBRIC = sr;
  SPICTURES = q.pictures;

  $("#mode-speaking").addEventListener("click", () => showScreen("#screen-speaking-start"));
  $("#btn-speaking-start").addEventListener("click", startSpeakingExam);
  $("#btn-speaking-restart").addEventListener("click", () => showScreen("#screen-home"));
}

initSpeaking();
