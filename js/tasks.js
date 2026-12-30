// tasks.js — 「タスク入力」ページ(MJ-005、2026-12-27作成、2026-12-29に名前変更・カレンダー画面を追加)
//
// 画面: ①カレンダー画面(月表示、タスクがある日は色付き、全部の日をクリック可)→ ②入力画面(その日の追加欄+その日のタスク表、時間順)。
//
// 読み込み: GASのURLが設定済みならGAS(doGet)から一覧と版(sha)を取得。未設定ならGitHubのJSONを読むだけ(保存不可)。
// 保存: GAS(doPost)へ送り、GASがGitHubのJSONとGoogleカレンダーを更新する。
//   本文はContent-Typeを付けずに送る(text/plainになり、ブラウザの事前確認(preflight)が起きない)。
// 合言葉・GASのURLはこの端末のlocalStorageにだけ保存する(ユーザー了承「合言葉は端末記憶でOK」)。

const Tasks = {
  RAW_URL: "https://raw.githubusercontent.com/gurii-gabreh/mirai-journal/main/data/tomorrow-tasks.json",
  KEY_URL: "miraiJournal.gasUrl",
  KEY_PASS: "miraiJournal.passphrase",
  sha: null,
  tasks: [],
  busy: false,
  view: "cal",      // "cal" または "day"
  day: null,         // 入力画面で開いている日(YYYY-MM-DD)
  calYear: null,
  calMonth: null,    // 0〜11
  editing: null,     // 編集中のタスクid(2026-12-29: やること・日付・時間を編集可)
  filter: "open",    // タスク一覧の表示: "open"(完了以外)/"done"(完了)/"deleted"(削除)/"all"(全部)。2026-12-30追加、端末に記憶
};
const KEY_FILTER = "miraiJournal.taskFilter";

function store(k, v) {
  try {
    if (v === undefined) return localStorage.getItem(k) || "";
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch (e) { return ""; }
  return "";
}
const gasUrl = () => store(Tasks.KEY_URL);
const passphrase = () => store(Tasks.KEY_PASS);

function escHtml(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function showMsg(text, type) {
  const el = document.getElementById("msg");
  el.innerHTML = text ? `<div class="alert alert-${type || "info"}">${escHtml(text)}</div>` : "";
}

// 日本時間の「明日」(YYYY-MM-DD)
function tomorrowJst() {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + 24 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

function formatDay(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const w = "日月火水木金土"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d}(${w})`;
}

function calBadge(t) {
  if (t.status === "削除") return `<span class="cal cal-none">${t.deletedBy === "calendar" ? "カレンダーで削除" : "削除済み"}</span>`;
  if (!t.calendarEventId) return `<span class="cal cal-none">未登録</span>`;
  if ((t.status === "完了") !== !!t.calendarDoneMarked) return `<span class="cal cal-pending">要更新</span>`;
  return `<span class="cal cal-ok">${t.status === "完了" ? "✅反映済み" : "登録済み"}</span>`;
}

function rowHtml(t, canWrite) {
  return t.id === Tasks.editing && canWrite ? `
      <tr class="editing" data-id="${escHtml(t.id)}">
        <td data-label="日付"><input class="form-input e-date" type="date" value="${escHtml(t.date)}" required /></td>
        <td data-label="やること"><input class="form-input e-title" type="text" maxlength="100" value="${escHtml(t.title)}" required /></td>
        <td data-label="時間"><input class="form-input e-time" type="time" value="${escHtml(t.time)}" aria-label="時間(空なら終日)" /></td>
        <td data-label="状態">${t.status === "完了" ? "完了" : "未完了"}</td>
        <td data-label="カレンダー">${calBadge(t)}</td>
        <td data-label="操作"><div class="row-actions"><button type="button" class="btn-primary e-save">保存</button><button type="button" class="btn-secondary e-cancel">やめる</button></div></td>
      </tr>` : `
      <tr class="${t.status === "完了" ? "done" : t.status === "削除" ? "deleted" : ""}" data-id="${escHtml(t.id)}">
        <td data-label="日付">${escHtml(formatDay(t.date))}</td>
        <td data-label="やること" class="task-title"><span>${escHtml(t.title)}</span></td>
        <td data-label="時間">${t.time ? escHtml(t.time) : "終日"}</td>
        <td data-label="状態">${t.status === "削除" ? "削除" : `<label class="done-label"><input type="checkbox" class="done-check" ${t.status === "完了" ? "checked" : ""} ${canWrite ? "" : "disabled"} /><span>${t.status === "完了" ? "完了" : "未完了"}</span></label>`}</td>
        <td data-label="カレンダー">${calBadge(t)}</td>
        <td data-label="操作"><div class="row-actions">${t.status === "削除"
          ? `<button type="button" class="btn-secondary restore-btn" ${canWrite ? "" : "disabled"}><i class="ti ti-arrow-back-up"></i> 元に戻す</button>`
          : `<button type="button" class="btn-secondary edit-btn" ${canWrite ? "" : "disabled"}><i class="ti ti-pencil"></i> 編集</button><button type="button" class="btn-secondary del-btn" ${canWrite ? "" : "disabled"}><i class="ti ti-trash"></i> 削除</button>`}</div></td>
      </tr>`;
}

function render() {
  const rows = document.getElementById("taskRows");
  renderCalendar();
  const canWrite = !!(gasUrl() && passphrase() && Tasks.sha);
  const list = Tasks.tasks.filter((t) => t.date === Tasks.day && t.status !== "削除").sort((a, b) => (a.time || "").localeCompare(b.time || "")); // 時間なし(終日)が一番上
  rows.innerHTML = list.length
    ? list.map((t) => rowHtml(t, canWrite)).join("")
    : `<tr><td colspan="6">この日のタスクはまだありません。上の欄から追加してください。</td></tr>`;
  // タスク一覧(カレンダー画面の一番下)
  const f = Tasks.filter;
  const all = Tasks.tasks
    .filter((t) => f === "all" || (f === "done" ? t.status === "完了" : f === "deleted" ? t.status === "削除" : (t.status !== "完了" && t.status !== "削除")))
    .sort((a, b) => (a.date + " " + (a.time || "")).localeCompare(b.date + " " + (b.time || "")));
  document.getElementById("allRows").innerHTML = all.length
    ? all.map((t) => rowHtml(t, canWrite)).join("")
    : `<tr><td colspan="6">${f === "done" ? "完了したタスクはありません。" : f === "deleted" ? "削除したタスクはありません。" : f === "open" ? "完了以外のタスクはありません。" : "タスクはまだありません。"}</td></tr>`;
  document.querySelectorAll(".flt-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.f === f));
  document.getElementById("addBtn").disabled = !canWrite || Tasks.busy;
  document.getElementById("syncBtn").disabled = !canWrite || Tasks.busy;
}

function jstToday() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function renderCalendar() {
  const y = Tasks.calYear, m = Tasks.calMonth;
  document.getElementById("calMonthLabel").textContent = `${y}年${m + 1}月`;
  const counts = {};
  Tasks.tasks.forEach((t) => { if (t.status !== "削除") counts[t.date] = (counts[t.date] || 0) + 1; });
  const today = jstToday();
  const firstDow = new Date(Date.UTC(y, m, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  let html = ["日", "月", "火", "水", "木", "金", "土"].map((d) => `<div class="cal-dow">${d}</div>`).join("");
  for (let i = 0; i < firstDow; i++) html += `<div class="cal-day empty"></div>`;
  for (let d = 1; d <= days; d++) {
    const ymd = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const n = counts[ymd] || 0;
    const cls = ["cal-day", n ? "has-task" : "", ymd === today ? "is-today" : ""].filter(Boolean).join(" ");
    html += `<button type="button" class="${cls}" data-date="${ymd}" title="${n ? n + "件" : "タスクなし"}">${d}</button>`;
  }
  document.getElementById("calGrid").innerHTML = html;
}

function moveMonth(delta) {
  let m = Tasks.calMonth + delta, y = Tasks.calYear;
  if (m < 0) { m = 11; y -= 1; }
  if (m > 11) { m = 0; y += 1; }
  Tasks.calMonth = m; Tasks.calYear = y;
  renderCalendar();
}

// ルーティンのチェック欄(2026-12-30): その日の記録を表示し、チェックするとすぐ記録(ジャーナル入力と共通の記録)
function renderRoutine() {
  const el = document.getElementById("routineChecks");
  if (!el) return;
  const day = Routine.dayOf(Tasks.day);
  const canWrite = !!(gasUrl() && passphrase());
  el.innerHTML = Routine.items.length
    ? Routine.items.map((n) => `<label class="r-item"><input type="checkbox" class="rt-check" value="${escHtml(n)}" ${day[n] ? "checked" : ""} ${canWrite ? "" : "disabled"} />${escHtml(n)}</label>`).join("")
    : `<p class="form-hint">ルーティンは未設定です(右上の「設定」で追加できます)。</p>`;
}

async function loadRoutine() {
  try { await Routine.load(); } catch (e) { showMsg("ルーティンを読み込めませんでした: " + e.message, "error"); }
  renderRoutine();
}

function showView(view, day) {
  Tasks.view = view;
  if (day) {
    Tasks.day = day;
    document.getElementById("fDate").value = day;
    document.getElementById("dayTitle").textContent = formatDay(day);
  }
  renderRoutine();
  document.getElementById("calView").hidden = view !== "cal";
  document.getElementById("dayView").hidden = view !== "day";
  render();
  window.scrollTo(0, 0);
}

// 戻り値: GASに接続できたらtrue(2026-12-30: 「この端末に記憶」の結果表示に使う)
async function load() {
  showMsg("");
  let connected = false;
  try {
    if (gasUrl()) {
      const r = await fetch(gasUrl() + "?action=list", { cache: "no-store" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || j.error);
      Tasks.sha = j.sha;
      Tasks.tasks = (j.data && j.data.tasks) || [];
      connected = true;
      if (j.deletedNow) showMsg(`Googleカレンダー側で削除された予定が${j.deletedNow}件あったため、そのタスクを「削除」にしました(一覧の「削除」で確認・元に戻せます)。`, "info");
      if (!passphrase()) showMsg("保存するには、下の「接続の設定」で合言葉を記憶してください。", "info");
    } else {
      const r = await fetch(Tasks.RAW_URL, { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      Tasks.sha = null;
      Tasks.tasks = j.tasks || [];
      showMsg("表示だけの状態です。保存するには、下の「接続の設定」でGASのURLと合言葉を記憶してください。", "info");
      document.getElementById("setup").open = true;
    }
  } catch (e) {
    showMsg("読み込みに失敗しました: " + e.message, "error");
  }
  render();
  return connected;
}

async function send(body) {
  if (Tasks.busy) return null;
  Tasks.busy = true; render();
  try {
    const r = await fetch(gasUrl(), { method: "POST", body: JSON.stringify(Object.assign({ passphrase: passphrase(), baseSha: Tasks.sha }, body)) });
    const j = await r.json();
    if (j.ok) {
      Tasks.sha = j.sha;
      Tasks.tasks = (j.data && j.data.tasks) || [];
      showMsg(j.message || "保存しました", "success");
      return j;
    }
    if (j.error === "unauthorized") showMsg("合言葉が違います。「接続の設定」を確認してください。", "error");
    else if (j.error === "conflict") {
      showMsg((j.message || "他から更新されていました。") + " 最新の内容を表示しました。もう一度操作してください。", "error");
      if (j.data) { Tasks.sha = j.sha; Tasks.tasks = j.data.tasks || []; } else { Tasks.busy = false; await load(); }
    } else showMsg("保存できませんでした: " + (j.message || j.error), "error");
    return j;
  } catch (e) {
    showMsg("通信に失敗しました: " + e.message, "error");
    return null;
  } finally {
    Tasks.busy = false; render();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const toggle = document.getElementById("menuToggle");
  const sidebar = document.getElementById("sidebar");
  toggle.addEventListener("click", () => sidebar.classList.toggle("open"));
  document.addEventListener("click", (e) => {
    if (!sidebar.contains(e.target) && !toggle.contains(e.target)) sidebar.classList.remove("open");
  });

  const t0 = jstToday();
  Tasks.calYear = Number(t0.slice(0, 4));
  Tasks.calMonth = Number(t0.slice(5, 7)) - 1;
  Tasks.day = tomorrowJst();
  document.getElementById("calPrev").addEventListener("click", () => moveMonth(-1));
  document.getElementById("calNext").addEventListener("click", () => moveMonth(1));
  document.getElementById("calGrid").addEventListener("click", (e) => {
    const b = e.target.closest(".cal-day[data-date]");
    if (b) showView("day", b.dataset.date);
  });
  document.getElementById("backBtn").addEventListener("click", () => { Tasks.editing = null; showView("cal"); });
  // ルーティン: ヘッダーの「設定」(共通のモーダル)と、入力画面のチェック
  Routine.initModal(renderRoutine, showMsg);
  document.getElementById("routineChecks").addEventListener("change", async (e) => {
    if (!e.target.classList.contains("rt-check")) return;
    const c = e.target; c.disabled = true;
    try {
      const j = await Routine.setCheck(Tasks.day, c.value, c.checked);
      showMsg(j.message || "記録しました", "success");
    } catch (err) {
      c.checked = !c.checked;
      showMsg("記録できませんでした: " + err.message, "error");
    } finally { c.disabled = false; }
  });
  document.getElementById("sUrl").value = gasUrl();
  document.getElementById("sPass").value = passphrase();

  document.getElementById("taskForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const task = {
      date: Tasks.day,
      title: document.getElementById("fTitle").value.trim(),
      time: document.getElementById("fTime").value,
    };
    if (!task.date || !task.title) { showMsg("やることを入れてください。", "error"); return; }
    const j = await send({ action: "add", task });
    if (j && j.ok) { document.getElementById("fTitle").value = ""; document.getElementById("fTime").value = ""; }
  });

  const onRowClick = async (e) => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    if (e.target.closest(".edit-btn")) { Tasks.editing = tr.dataset.id; render(); return; }
    if (e.target.closest(".e-cancel")) { Tasks.editing = null; render(); return; }
    if (e.target.closest(".del-btn")) {
      const t = Tasks.tasks.find((x) => x.id === tr.dataset.id);
      if (!confirm(`「${t ? t.title : ""}」を削除しますか?(Googleカレンダーの予定も削除します。一覧の「削除」から元に戻せます)`)) return;
      await send({ action: "delete", id: tr.dataset.id });
      return;
    }
    if (e.target.closest(".restore-btn")) { await send({ action: "restore", id: tr.dataset.id }); return; }
    if (e.target.closest(".e-save")) {
      const title = tr.querySelector(".e-title").value.trim();
      const date = tr.querySelector(".e-date").value;
      const time = tr.querySelector(".e-time").value;
      if (!title || !date) { showMsg("日付とやることを入れてください。", "error"); return; }
      const j = await send({ action: "edit", id: tr.dataset.id, title, date, time });
      if (j && j.ok) { Tasks.editing = null; render(); }
    }
  };
  const onRowChange = (e) => {
    if (!e.target.classList.contains("done-check")) return;
    const id = e.target.closest("tr").dataset.id;
    send({ action: "setStatus", id, done: e.target.checked });
  };
  // 入力画面の表と、カレンダー画面のタスク一覧で同じ操作(チェック・編集)ができる
  ["taskRows", "allRows"].forEach((tid) => {
    document.getElementById(tid).addEventListener("click", onRowClick);
    document.getElementById(tid).addEventListener("change", onRowChange);
  });
  // タスク一覧の切り替え(完了以外/完了/全部)。最後に選んだものを端末に記憶
  try { const f = localStorage.getItem(KEY_FILTER); if (["open", "done", "deleted", "all"].includes(f)) Tasks.filter = f; } catch (e) {}
  document.querySelectorAll(".flt-btn").forEach((btn) => btn.addEventListener("click", () => {
    Tasks.filter = btn.dataset.f;
    try { localStorage.setItem(KEY_FILTER, Tasks.filter); } catch (e) {}
    render();
  }));

  document.getElementById("syncBtn").addEventListener("click", () => send({ action: "syncCalendar" }));
  document.getElementById("reloadBtn").addEventListener("click", load);
  document.getElementById("saveSetup").addEventListener("click", async () => {
    store(Tasks.KEY_URL, document.getElementById("sUrl").value.trim());
    store(Tasks.KEY_PASS, document.getElementById("sPass").value);
    showMsg("接続を確認しています…", "info");
    const ok = await load();
    if (!gasUrl()) showMsg("GASのURLが空です。URLを入れてから「この端末に記憶」を押してください。", "error");
    else if (ok && passphrase()) showMsg("この端末に記憶しました(GASに接続OK)。合言葉が正しいかは、最初の保存のときに確かめます。", "success");
    else if (ok) showMsg("GASに接続できました。保存するには合言葉も入れて記憶してください。", "info");
    else showMsg("記憶しましたが、GASに接続できませんでした。URL(/exec で終わるもの)を確認してください。", "error");
    window.scrollTo(0, 0);
  });
  document.getElementById("clearSetup").addEventListener("click", async () => {
    store(Tasks.KEY_URL, null); store(Tasks.KEY_PASS, null);
    document.getElementById("sUrl").value = ""; document.getElementById("sPass").value = "";
    await load();
    showMsg("この端末の記憶を消しました。", "info");
  });

  load();
  loadRoutine();
});
