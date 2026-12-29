// journal-input.js — 「ジャーナル入力」ページ(2026-12-29、ユーザー依頼「ジャーナルは手で入力もできるようにしたい」)
//
// 手入力ひな形(docs/manual-entry-template.md)と同じ項目: 日付・本文・習慣の○×・関連する目標。
// 本文は5つの欄(2026-12-29 ユーザー依頼): 今日やったこと・できたこと・できなかったこと・改善点・明日やること。
// 保存時に「【見出し】\n内容」の1つの文章にまとめて日報欄へ(空の欄は書かない、ユーザー選択)。
// 明日やることは、日付の翌日のタスクとしてタスク入力・Googleカレンダーにも登録(時間なしは終日、ユーザー選択)。
// 習慣の○×は「今日やったこと」欄(2026-12-29 ユーザー依頼): いつもやること(profile.jsonのroutineItems)をチェック欄で表示し、
// チェック=○・なし=×としてhabitsに保存。いつもやることはヘッダーの「設定」(モーダル)で追加・削除し、GAS経由でprofile.jsonへ保存。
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

let routine = [];      // いつもやること
let editing = [];      // モーダルで編集中の一覧

function renderDoneList() {
  const el = document.getElementById("doneList");
  const checked = new Set([...el.querySelectorAll(".r-item input:checked")].map((c) => c.value));
  el.innerHTML = routine.length
    ? routine.map((n) => `<label class="r-item"><input type="checkbox" value="${escHtml(n)}" ${checked.has(n) ? "checked" : ""} />${escHtml(n)}</label>`).join("")
    : `<p class="form-hint">いつもやることは未設定です(右上の「設定」で追加できます)。</p>`;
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
    ["明日やること", tomorrow.map((t) => "・" + t.title + (t.time ? " " + t.time : "(終日)")).join("\n")],
  ];
  return sec.filter(([, v]) => v).map(([k, v]) => `【${k}】\n${v}`).join("\n\n");
}

function renderRoutineModal() {
  document.getElementById("routineList").innerHTML = editing.length
    ? editing.map((n, i) => `<li><span>${escHtml(n)}</span><button type="button" class="btn-secondary btn-icon rm-del" data-i="${i}" aria-label="${escHtml(n)}を消す">✕</button></li>`).join("")
    : `<li><span class="form-hint">まだありません</span></li>`;
}

async function loadGoals() {
  const el = document.getElementById("goalList");
  try {
    const r = await fetch(PROFILE_URL, { cache: "no-store" });
    const p = await r.json();
    routine = Array.isArray(p.routineItems) ? p.routineItems : [];
    renderDoneList();
    const goals = p.goals || [];
    el.innerHTML = goals.length
      ? goals.map((g) => `<label class="goal-check"><input type="checkbox" class="g-id" value="${escHtml(g.id)}" />${escHtml(g.title || g.name || g.id)}</label>`).join("")
      : `<p class="form-hint">目標はまだ登録されていません。</p>`;
  } catch (e) {
    el.innerHTML = `<p class="form-hint">目標を読み込めませんでした(${escHtml(e.message)})。目標なしで保存できます。</p>`;
    renderDoneList();
  }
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
      ["jDid", "jGood", "jBad", "jImprove"].forEach((id) => (document.getElementById(id).value = ""));
      document.getElementById("tomorrowRows").innerHTML = "";
      addTomorrowRow();
      document.getElementById("extraRows").innerHTML = "";
      document.querySelectorAll("#doneList .r-item input").forEach((c) => (c.checked = false));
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
  // ヘッダーの「設定」: いつもやることのモーダル
  const modal = document.getElementById("routineModal");
  document.getElementById("settingsBtn").addEventListener("click", () => { editing = routine.slice(); renderRoutineModal(); modal.hidden = false; });
  document.getElementById("closeRoutine").addEventListener("click", () => { modal.hidden = true; });
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.hidden = true; });
  const addR = () => {
    const inp = document.getElementById("newRoutine"); const v = inp.value.trim();
    if (v && !editing.includes(v)) editing.push(v);
    inp.value = ""; renderRoutineModal();
  };
  document.getElementById("addRoutine").addEventListener("click", addR);
  document.getElementById("newRoutine").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addR(); } });
  document.getElementById("routineList").addEventListener("click", (e) => {
    const b = e.target.closest(".rm-del"); if (!b) return;
    editing.splice(Number(b.dataset.i), 1); renderRoutineModal();
  });
  document.getElementById("saveRoutine").addEventListener("click", async () => {
    const url = store(KEY_URL), pass = store(KEY_PASS);
    if (!url || !pass) { modal.hidden = true; showMsg("保存するには、タスク入力ページの「接続の設定」でGASのURLと合言葉を記憶してください。", "error"); return; }
    const btn = document.getElementById("saveRoutine"); btn.disabled = true;
    try {
      const r = await fetch(url, { method: "POST", body: JSON.stringify({ passphrase: pass, action: "saveRoutine", items: editing }) });
      const j = await r.json();
      if (j.ok) { routine = j.items || editing.slice(); renderDoneList(); modal.hidden = true; showMsg(j.message || "保存しました", "success"); }
      else showMsg(j.error === "unauthorized" ? "合言葉が違います。" : "保存できませんでした: " + (j.message || j.error), "error");
    } catch (err) { showMsg("通信に失敗しました: " + err.message, "error"); }
    finally { btn.disabled = false; }
  });
  document.getElementById("jiForm").addEventListener("submit", save);
  if (!store(KEY_URL) || !store(KEY_PASS)) showMsg("保存するには、タスク入力ページの「接続の設定」でGASのURLと合言葉を記憶してください。", "info");
  loadGoals();
});
