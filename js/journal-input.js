// journal-input.js — 「ジャーナル入力」ページ(2026-12-29、ユーザー依頼「ジャーナルは手で入力もできるようにしたい」)
//
// 手入力ひな形(docs/manual-entry-template.md)と同じ項目: 日付・本文・習慣の○×・関連する目標。
// 本文は5つの欄(2026-12-29 ユーザー依頼): 今日やったこと・できたこと・できなかったこと・改善点・明日やること。
// 保存時に「【見出し】\n内容」の1つの文章にまとめて日報欄へ(空の欄は書かない、ユーザー選択)。
// 明日やることは、日付の翌日のタスクとしてタスク入力・Googleカレンダーにも登録(時間なしは終日、ユーザー選択)。
// 習慣の○×は「今日やったこと」欄: ルーティン(profile.jsonのroutineItems)をチェック欄で表示し、チェック=○・なし=×としてhabitsに保存。
// 2026-12-30: ルーティンはタスク入力と共通(js/routine.js)。その日の記録(routine-log.json)を読んで最初からチェックを付け、
// 保存するとGASがルーティンの記録にも反映する(タスク入力と両方向で連動)。設定はヘッダーの「設定」(共通のモーダル)。
// 保存はGAS(gas/Code.gs の addJournal)が data/journals.json に書き込む(同じ日があれば日報欄に追記)。
// GASのURLと合言葉は、タスク入力ページと同じlocalStorageの値を使う(端末ごとに1回設定)。

const KEY_URL = "miraiJournal.gasUrl";
const KEY_PASS = "miraiJournal.passphrase";
const PROFILE_URL = "https://raw.githubusercontent.com/gurii-gabreh/mirai-journal/main/data/profile.json";

function store(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
function escHtml(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function showMsg(text, type) {
  document.getElementById("msg").innerHTML = text ? `<div class="alert alert-${type || "info"}">${escHtml(text)}</div>` : "";
}
function todayJst() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }

// ルーティンのチェック欄。その日の記録(タスク入力で付けたチェックを含む)を最初から反映する
function renderDoneList() {
  const el = document.getElementById("doneList");
  const day = Routine.dayOf(document.getElementById("jDate").value);
  el.innerHTML = Routine.items.length
    ? Routine.items.map((n) => `<label class="r-item"><input type="checkbox" value="${escHtml(n)}" ${day[n] ? "checked" : ""} />${escHtml(n)}</label>`).join("")
    : `<p class="form-hint">ルーティンは未設定です(右上の「設定」で追加できます)。</p>`;
}

function addExtraRow() {
  const row = document.createElement("div");
  row.className = "extra-row";
  row.innerHTML = `<input type="checkbox" class="x-done" checked aria-label="やった" />
    <input class="form-input x-name" type="text" maxlength="40" placeholder="例: 読書" />
    <button type="button" class="btn-secondary btn-icon x-del" aria-label="この行を消す">✕</button>`;
  document.getElementById("extraRows").appendChild(row);
  row.querySelector(".x-name").focus();
}

function addTomorrowRow() {
  const row = document.createElement("div");
  row.className = "tm-row";
  row.innerHTML = `<input class="form-input tm-title" type="text" maxlength="100" placeholder="例: ジム" />
    <input class="form-input tm-time" type="time" aria-label="時間(空なら終日)" />
    <button type="button" class="btn-secondary btn-icon tm-del" aria-label="この行を消す">✕</button>`;
  document.getElementById("tomorrowRows").appendChild(row);
}

function buildBody(tomorrow) {
  const sec = [
    ["今日やったこと", document.getElementById("jDid").value.trim()],
    ["できたこと", document.getElementById("jGood").value.trim()],
    ["できなかったこと", document.getElementById("jBad").value.trim()],
    ["改善点", document.getElementById("jImprove").value.trim()],
    // 明日やること: 内容(自由に、2026-12-31追加)+タスクの行
    ["明日やること", [document.getElementById("jTomorrowNote").value.trim()].concat(tomorrow.map((t) => "・" + t.title + (t.time ? " " + t.time : "(終日)"))).filter(Boolean).join("\n")],
  ];
  return sec.filter(([, v]) => v).map(([k, v]) => `【${k}】\n${v}`).join("\n\n");
}

async function loadGoals() {
  const el = document.getElementById("goalList");
  try {
    const r = await fetch(PROFILE_URL, { cache: "no-store" });
    const p = await r.json();
    const goals = p.goals || [];
    el.innerHTML = goals.length
      ? goals.map((g) => `<label class="goal-check"><input type="checkbox" class="g-id" value="${escHtml(g.id)}" />${escHtml(g.title || g.name || g.id)}</label>`).join("")
      : `<p class="form-hint">目標はまだ登録されていません。</p>`;
  } catch (e) {
    el.innerHTML = `<p class="form-hint">目標を読み込めませんでした(${escHtml(e.message)})。目標なしで保存できます。</p>`;
  }
}

async function loadRoutine() {
  try { await Routine.load(); } catch (e) { showMsg("ルーティンを読み込めませんでした: " + e.message, "error"); }
  renderDoneList();
}

let busy = false;
async function save(e) {
  e.preventDefault();
  if (busy) return;
  const url = store(KEY_URL), pass = store(KEY_PASS);
  if (!url || !pass) { showMsg("保存するには、タスク入力ページの「接続の設定」でGASのURLと合言葉を記憶してください。", "error"); return; }
  const date = document.getElementById("jDate").value;
  if (!date) { showMsg("日付を入れてください。", "error"); return; }
  const tomorrowTasks = [...document.querySelectorAll(".tm-row")]
    .map((r) => ({ title: r.querySelector(".tm-title").value.trim(), time: r.querySelector(".tm-time").value }))
    .filter((t) => t.title);
  const body = buildBody(tomorrowTasks);
  const habits = [...document.querySelectorAll("#doneList .r-item input")].map((c) => ({ name: c.value, done: c.checked }))
    .concat([...document.querySelectorAll(".extra-row")].map((r) => ({ name: r.querySelector(".x-name").value.trim(), done: r.querySelector(".x-done").checked })))
    .filter((h) => h.name);
  const goalIds = [...document.querySelectorAll(".g-id:checked")].map((c) => c.value);
  if (!body && !habits.some((h) => h.done)) { showMsg("どれか1つは入力してください。", "error"); window.scrollTo(0, 0); return; }
  busy = true; document.getElementById("saveBtn").disabled = true;
  try {
    const r = await fetch(url, { method: "POST", body: JSON.stringify({ passphrase: pass, action: "addJournal", date, body, habits, goalIds, tomorrowTasks }) });
    const j = await r.json();
    if (j.ok) {
      showMsg(j.message || "保存しました", "success");
      ["jDid", "jGood", "jBad", "jImprove", "jTomorrowNote"].forEach((id) => (document.getElementById(id).value = ""));
      document.getElementById("tomorrowRows").innerHTML = "";
      addTomorrowRow();
      document.getElementById("extraRows").innerHTML = "";
      // ルーティンのチェックは、その日の記録として残っているので消さない(記録を読み直して反映)
      habits.forEach((h) => { if (Routine.items.includes(h.name)) Routine.days[date] = Object.assign({}, Routine.dayOf(date), { [h.name]: h.done }); });
      renderDoneList();
      document.querySelectorAll(".g-id").forEach((c) => (c.checked = false));
    } else if (j.error === "unauthorized") showMsg("合言葉が違います。タスク入力ページの「接続の設定」を確認してください。", "error");
    else if (j.error === "tasks_failed") showMsg(j.message, "error");
    else showMsg("保存できませんでした: " + (j.message || j.error) + "(入力内容は残っています)", "error");
  } catch (err) {
    showMsg("通信に失敗しました: " + err.message + "(入力内容は残っています)", "error");
  } finally {
    busy = false; document.getElementById("saveBtn").disabled = false;
    window.scrollTo(0, 0);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const toggle = document.getElementById("menuToggle");
  const sidebar = document.getElementById("sidebar");
  toggle.addEventListener("click", () => sidebar.classList.toggle("open"));
  document.addEventListener("click", (e) => {
    if (!sidebar.contains(e.target) && !toggle.contains(e.target)) sidebar.classList.remove("open");
  });
  document.getElementById("jDate").value = todayJst();
  document.getElementById("addDone").addEventListener("click", addExtraRow);
  addTomorrowRow();
  document.getElementById("addTomorrow").addEventListener("click", addTomorrowRow);
  document.getElementById("tomorrowRows").addEventListener("click", (e) => {
    if (e.target.closest(".tm-del")) e.target.closest(".tm-row").remove();
  });
  document.getElementById("extraRows").addEventListener("click", (e) => {
    if (e.target.closest(".x-del")) e.target.closest(".extra-row").remove();
  });
  // ヘッダーの「設定」: ルーティンのモーダル(js/routine.js、タスク入力と共通)
  Routine.initModal(renderDoneList, showMsg);
  document.getElementById("jDate").addEventListener("change", renderDoneList);
  document.getElementById("jiForm").addEventListener("submit", save);
  if (!store(KEY_URL) || !store(KEY_PASS)) showMsg("保存するには、タスク入力ページの「接続の設定」でGASのURLと合言葉を記憶してください。", "info");
  loadGoals();
  loadRoutine();
});
