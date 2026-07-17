let QUESTIONS = null;
let RUBRIC = null;

const state = {
  pictures: [],
  emails: [],
  essay: null,
  results: { part1: [], part2: [], part3: [] },
  examActive: false,
};

let activeTimer = null;

// ---------- 工具 ----------

function $(sel) { return document.querySelector(sel); }
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function fmtTime(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, "0");
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.add("hidden"));
  $(id).classList.remove("hidden");
}

// ---------- 計時器（時間到強制結束，不可暫停延長） ----------

class Timer {
  constructor(totalSeconds, onTick, onExpire) {
    this.deadline = Date.now() + totalSeconds * 1000;
    this.onTick = onTick;
    this.onExpire = onExpire;
    this.expired = false;
    this._tick();
  }
  _tick() {
    const remaining = Math.max(0, this.deadline - Date.now());
    const remainingSec = remaining / 1000;
    this.onTick(remainingSec);
    if (remainingSec <= 0 && !this.expired) {
      this.expired = true;
      this.stop();
      this.onExpire();
      return;
    }
    this._raf = setTimeout(() => this._tick(), 200);
  }
  stop() {
    clearTimeout(this._raf);
  }
}

function startTimer(totalSeconds, onExpire) {
  if (activeTimer) activeTimer.stop();
  const box = $("#timer-box");
  const clock = $("#timer-clock");
  box.classList.remove("hidden");
  activeTimer = new Timer(
    totalSeconds,
    (remaining) => {
      clock.textContent = fmtTime(remaining);
      box.classList.toggle("warning", remaining <= 60);
    },
    onExpire
  );
  return activeTimer;
}

function stopTimer() {
  if (activeTimer) activeTimer.stop();
  activeTimer = null;
  $("#timer-box").classList.add("hidden");
}

// ---------- 離開頁面警告 ----------
window.addEventListener("beforeunload", (e) => {
  if (state.examActive) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ---------- 評分 API ----------

async function gradeItem(part, payload) {
  try {
    const res = await fetch("/api/grade", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ part, payload }),
    });
    const data = await res.json();
    if (!res.ok) {
      return await selfGradeFallback(part, data.error || "未知錯誤");
    }
    return data;
  } catch (err) {
    return await selfGradeFallback(part, err.message);
  }
}

// AI 評分無法使用時（例如 API 額度不足），改用官方評分標準讓考生自評
function selfGradeFallback(part, errorMsg) {
  return new Promise((resolve) => {
    const levels = RUBRIC[part].levels;
    $("#grading-spinner").classList.add("hidden");
    $("#grading-status").classList.add("hidden");
    const panel = $("#self-grade-panel");
    panel.classList.remove("hidden");
    panel.innerHTML = `
      <div class="self-grade-notice">⚠️ AI 評分暫時無法使用（${errorMsg}），請依照 ${RUBRIC[part].name} 官方評分標準，自行選出最符合這題作答的等級：</div>
      <div class="self-grade-options">
        ${levels
          .map(
            (l) => `
          <button class="self-grade-btn" data-score="${l.score}">
            <strong>${l.label}</strong>
            <span>${l.desc}</span>
          </button>`
          )
          .join("")}
      </div>
    `;
    panel.querySelectorAll(".self-grade-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const score = Number(btn.dataset.score);
        const level = levels.find((l) => l.score === score);
        panel.classList.add("hidden");
        panel.innerHTML = "";
        $("#grading-spinner").classList.remove("hidden");
        $("#grading-status").classList.remove("hidden");
        resolve({
          score,
          maxScore: RUBRIC[part].maxScorePerItem,
          feedback: `（自評）${level.desc}`,
          selfGraded: true,
        });
      });
    });
  });
}

// ---------- Part 1：看圖造句 ----------

function renderPart1() {
  const nav = $("#p1-nav");
  const box = $("#p1-questions");
  nav.innerHTML = "";
  box.innerHTML = "";

  state.pictures.forEach((pic, idx) => {
    const navBtn = document.createElement("button");
    navBtn.textContent = idx + 1;
    navBtn.dataset.idx = idx;
    navBtn.addEventListener("click", () => switchP1Question(idx));
    nav.appendChild(navBtn);

    const card = document.createElement("div");
    card.className = "q-card";
    card.id = `p1-card-${idx}`;
    card.innerHTML = `
      <div class="scene-box"><img src="images/${pic.scene}.jpg" alt="題目情境圖片" loading="lazy"></div>
      <div class="required-words">
        <span>${pic.words[0]}</span>
        <span>${pic.words[1]}</span>
      </div>
      <textarea id="p1-answer-${idx}" placeholder="請使用以上兩個字詞，寫出一個切合圖片的句子..."></textarea>
    `;
    box.appendChild(card);

    card.querySelector("textarea").addEventListener("input", () => {
      navBtn.classList.toggle("answered", card.querySelector("textarea").value.trim().length > 0);
    });
  });

  switchP1Question(0);
}

function switchP1Question(idx) {
  document.querySelectorAll("#p1-nav button").forEach((b) => b.classList.toggle("active", Number(b.dataset.idx) === idx));
  document.querySelectorAll("#p1-questions .q-card").forEach((c) => c.classList.add("hidden"));
  $(`#p1-card-${idx}`).classList.remove("hidden");
}

function lockPart1() {
  document.querySelectorAll("#p1-questions textarea").forEach((t) => (t.disabled = true));
  $("#btn-p1-done").disabled = true;
}

async function finishPart1() {
  stopTimer();
  lockPart1();
  showScreen("#screen-grading");
  $("#grading-status").textContent = "Part 1 評分中，請稍候...";

  const results = [];
  for (let i = 0; i < state.pictures.length; i++) {
    const pic = state.pictures[i];
    const answer = $(`#p1-answer-${i}`)?.value || "";
    const r = await gradeItem("part1", {
      sceneDescription: pic.desc,
      words: pic.words,
      answer,
    });
    results.push({ ...r, answer, words: pic.words, sceneDesc: pic.desc, label: `Part 1 - 第 ${i + 1} 題` });
    $("#grading-status").textContent = `Part 1 評分中... (${i + 1}/${state.pictures.length})`;
  }
  state.results.part1 = results;
  runPart2();
}

function runPart1() {
  renderPart1();
  showScreen("#screen-part1");
  startTimer(RUBRIC.part1.timeLimitSec, finishPart1);
}

// ---------- Part 2：回覆郵件（兩題，各自 10 分鐘依序進行）----------

let p2Index = 0;

function renderPart2Question() {
  const email = state.emails[p2Index];
  $("#p2-sub").textContent = `（第 ${p2Index + 1} / 2 題，10 分鐘）`;
  $("#p2-question").innerHTML = `
    <div class="q-card">
      <div class="email-box">
        <div class="meta">From: ${email.from}<br>Subject: ${email.subject}<br>Sent: ${email.sent}</div>
        ${email.body.replace(/</g, "&lt;")}
      </div>
      <div class="instruction-box">${email.instruction}</div>
      <textarea id="p2-answer" placeholder="(Type your response here.)"></textarea>
    </div>
  `;
}

function lockPart2() {
  const ta = $("#p2-answer");
  if (ta) ta.disabled = true;
  $("#btn-p2-done").disabled = true;
}

async function finishPart2Question() {
  stopTimer();
  lockPart2();
  showScreen("#screen-grading");
  $("#grading-status").textContent = `Part 2 第 ${p2Index + 1} 題評分中，請稍候...`;

  const email = state.emails[p2Index];
  const answer = $("#p2-answer")?.value || "";
  const r = await gradeItem("part2", {
    subject: email.subject,
    body: email.body,
    instruction: email.instruction,
    answer,
  });
  state.results.part2.push({ ...r, answer, subject: email.subject, label: `Part 2 - 第 ${p2Index + 1} 題` });

  p2Index++;
  if (p2Index < state.emails.length) {
    $("#btn-p2-done").disabled = false;
    runPart2();
  } else {
    runPart3();
  }
}

function runPart2() {
  renderPart2Question();
  showScreen("#screen-part2");
  startTimer(RUBRIC.part2.timeLimitSec, finishPart2Question);
}

// ---------- Part 3：申論寫作 ----------

function renderPart3() {
  $("#p3-question").innerHTML = `
    <div class="q-card">
      <div class="essay-prompt">${state.essay.prompt}</div>
      <textarea id="p3-answer" placeholder="請開始寫作，建議至少 300 字..."></textarea>
      <div class="word-count" id="p3-wordcount">0 words</div>
    </div>
  `;
  $("#p3-answer").addEventListener("input", () => {
    const words = $("#p3-answer").value.trim().split(/\s+/).filter(Boolean).length;
    $("#p3-wordcount").textContent = `${words} words`;
  });
}

function lockPart3() {
  const ta = $("#p3-answer");
  if (ta) ta.disabled = true;
  $("#btn-p3-done").disabled = true;
}

async function finishPart3() {
  stopTimer();
  lockPart3();
  showScreen("#screen-grading");
  $("#grading-status").textContent = "Part 3 評分中，請稍候（申論寫作評分可能需要較長時間）...";

  const answer = $("#p3-answer")?.value || "";
  const r = await gradeItem("part3", { prompt: state.essay.prompt, answer });
  state.results.part3 = [{ ...r, answer, prompt: state.essay.prompt, label: "Part 3 - 申論寫作" }];

  state.examActive = false;
  showResults();
}

function runPart3() {
  renderPart3();
  showScreen("#screen-part3");
  startTimer(RUBRIC.part3.timeLimitSec, finishPart3);
}

// ---------- 結果畫面 ----------

function showResults() {
  stopTimer();
  const all = [...state.results.part1, ...state.results.part2, ...state.results.part3];
  const rawTotal = all.reduce((s, r) => s + r.score, 0);
  const maxTotal = RUBRIC.part1.maxScorePerItem * 5 + RUBRIC.part2.maxScorePerItem * 2 + RUBRIC.part3.maxScorePerItem * 1;
  const estimated200 = Math.round((rawTotal / maxTotal) * 200);

  $("#result-summary").innerHTML = `
    <div class="score-tile"><div class="num">${rawTotal} / ${maxTotal}</div><div class="lbl">原始總分</div></div>
    <div class="score-tile"><div class="num">${estimated200}</div><div class="lbl">推估 0-200 量表分數（僅供參考）</div></div>
    <div class="score-tile"><div class="num">${state.results.part1.reduce((s, r) => s + r.score, 0)} / 15</div><div class="lbl">Part 1</div></div>
    <div class="score-tile"><div class="num">${state.results.part2.reduce((s, r) => s + r.score, 0)} / 8</div><div class="lbl">Part 2</div></div>
    <div class="score-tile"><div class="num">${state.results.part3.reduce((s, r) => s + r.score, 0)} / 5</div><div class="lbl">Part 3</div></div>
  `;

  $("#result-detail").innerHTML =
    all.map((r) => renderResultItem(r)).join("") +
    `<p class="scale-note">${RUBRIC.scaleNote}</p>`;

  showScreen("#screen-result");
}

function esc(s) {
  return (s || "").replace(/</g, "&lt;");
}

function renderResultItem(r) {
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
    ? `<div class="error-list-empty">沒有發現錯誤，這題答得很好。</div>`
    : "";

  return `
    <div class="result-item">
      <div class="row1">
        <h4>${r.label}</h4>
        <span class="score-badge">${r.score} / ${r.maxScore}</span>
      </div>
      <div class="answer-text">${esc(r.answer) || "（空白）"}</div>
      <div class="feedback">${esc(r.feedback)}</div>
      ${errorsHtml}
    </div>
  `;
}

// ---------- 啟動流程 ----------

function pickQuestions() {
  state.pictures = shuffle(QUESTIONS.pictures).slice(0, 5);
  state.emails = shuffle(QUESTIONS.emails).slice(0, 2);
  state.essay = shuffle(QUESTIONS.essays)[0];
  state.results = { part1: [], part2: [], part3: [] };
  p2Index = 0;
}

function startExam() {
  pickQuestions();
  state.examActive = true;
  runPart1();
}

async function init() {
  const [q, r] = await Promise.all([
    fetch("data/questions.json").then((res) => res.json()),
    fetch("data/rubric.json").then((res) => res.json()),
  ]);
  QUESTIONS = q;
  RUBRIC = r;

  $("#mode-writing").addEventListener("click", () => showScreen("#screen-start"));
  $("#btn-start").addEventListener("click", startExam);
  $("#btn-p1-done").addEventListener("click", finishPart1);
  $("#btn-p2-done").addEventListener("click", finishPart2Question);
  $("#btn-p3-done").addEventListener("click", finishPart3);
  $("#btn-restart").addEventListener("click", () => showScreen("#screen-home"));
}

init();
