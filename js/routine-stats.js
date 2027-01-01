// routine-stats.js — 「ルーティン集計」ページ(2026-12-30、ユーザー依頼「一週間や月ごとで集計できる仕様にして、グラフ化したい」)
//
// 記録: data/routine-log.json(タスク入力・ジャーナル入力のチェック)。一覧: profile.json の routineItems。
// 週は月曜はじまり。達成率 = その期間の今日までの日数のうち○の日数(記録が無い日は未実施として数える)。
// グラフは1系列なので単色・凡例なし。値は棒の横に直接表示し、日ごとの棒は触れると内訳を表示。表でも見られる。

const S = { period: "week", offset: 0 };
const KEY_PERIOD = "miraiJournal.statsPeriod";
const DAY = 86400000;

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayJst = () => ymd(Date.now() + 9 * 3600 * 1000);
const msOf = (d) => Date.parse(d + "T00:00:00Z");
const fmt = (d) => { const t = new Date(msOf(d)); return `${t.getUTCMonth() + 1}/${t.getUTCDate()}(${"日月火水木金土"[t.getUTCDay()]})`; };

function showMsg(text, type) {
  document.getElementById("msg").innerHTML = text ? `<div class="alert alert-${type || "info"}">${esc(text)}</div>` : "";
}

// 期間の日付一覧
function periodDays() {
  const today = todayJst();
  if (S.period === "week") {
    const dow = (new Date(msOf(today)).getUTCDay() + 6) % 7;
    const mon = msOf(today) - dow * DAY + S.offset * 7 * DAY;
    return [...Array(7)].map((_, i) => ymd(mon + i * DAY));
  }
  const t = new Date(msOf(today));
  const y = t.getUTCFullYear(), m = t.getUTCMonth() + S.offset;
  const first = Date.UTC(y, m, 1), n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return [...Array(n)].map((_, i) => ymd(first + i * DAY));
}

function render() {
  const days = periodDays();
  const today = todayJst();
  const counted = days.filter((d) => d <= today);
  const items = Routine.items;
  document.querySelectorAll(".per-btn").forEach((b) => b.classList.toggle("active", b.dataset.p === S.period));
  const d0 = new Date(msOf(days[0]));
  document.getElementById("periodLabel").textContent = S.period === "week"
    ? `${fmt(days[0])}〜${fmt(days[6])}`
    : `${d0.getUTCFullYear()}年${d0.getUTCMonth() + 1}月`;
  document.getElementById("nextBtn").disabled = S.offset >= 0;

  // ① ルーティンごとの達成率(横棒)
  const rate = document.getElementById("rateChart");
  if (!items.length) {
    rate.innerHTML = `<p class="form-hint">ルーティンが未設定です(タスク入力・ジャーナル入力の「設定」で追加できます)。</p>`;
  } else if (!counted.length) {
    rate.innerHTML = `<p class="form-hint">この期間はまだ始まっていません。</p>`;
  } else {
    rate.innerHTML = items.map((n) => {
      const done = counted.filter((d) => Routine.dayOf(d)[n]).length;
      const pct = Math.round((done / counted.length) * 100);
      return `<div class="rate-row"><span class="rate-name">${esc(n)}</span>
        <div class="rate-track" role="img" aria-label="${esc(n)} ${done}/${counted.length}日 ${pct}%"><div class="rate-fill" style="width:${pct}%"></div></div>
        <span class="rate-val">${done}/${counted.length}日 ${pct}%</span></div>`;
    }).join("");
  }
  document.getElementById("rateNote").textContent = counted.length && counted.length < days.length
    ? `今日までの${counted.length}日で集計しています(記録が無い日は未実施として数えます)。`
    : "記録が無い日は未実施として数えます。";

  // ② 日ごとの達成数(縦棒、最大=ルーティンの数)
  const max = Math.max(items.length, 1);
  document.getElementById("dayChart").innerHTML = days.map((d) => {
    const day = Routine.dayOf(d);
    const doneList = items.filter((n) => day[n]);
    const h = Math.round((doneList.length / max) * 100);
    const future = d > today;
    const tip = `${fmt(d)}\n${future ? "これから" : `${doneList.length}/${items.length}件` + (doneList.length ? "\n" + doneList.join("・") : "")}`;
    return `<div class="day-col${future ? " future" : ""}" data-tip="${esc(tip)}" tabindex="0" aria-label="${esc(tip.replace(/\n/g, " "))}"><div class="day-bar${doneList.length ? "" : " zero"}" style="height:${h}%"></div></div>`;
  }).join("");
  const step = days.length > 7 ? 5 : 1;  // 月表示は5日ごとにラベル
  document.getElementById("dayAxis").innerHTML = days.map((d, i) => {
    const t = new Date(msOf(d));
    const show = step === 1 || (i + 1) % step === 0 || i === 0;
    return `<span>${show ? (step === 1 ? fmt(d).replace(/^\d+\//, "") : t.getUTCDate()) : ""}</span>`;
  }).join("");
  document.getElementById("dayNote").textContent = `棒の高さ=その日に○を付けたルーティンの数(最大${items.length}件)。棒に触れると内訳が出ます。`;

  renderDev(days, today, step);

  // 表
  document.getElementById("dataTable").innerHTML =
    `<thead><tr><th>日付</th>${items.map((n) => `<th>${esc(n)}</th>`).join("")}<th>合計</th><th>開発時間</th></tr></thead><tbody>` +
    counted.map((d) => { const day = Routine.dayOf(d); const c = items.filter((n) => day[n]).length; const v = DEV.days[d];
      return `<tr><td>${fmt(d)}</td>${items.map((n) => `<td>${day[n] ? "○" : "×"}</td>`).join("")}<td>${c}/${items.length}</td><td>${v ? fmtMin(devMin(v)) + (isRec(v) ? "(記録)" : "(目安)") : "—"}</td></tr>`; }).join("") +
    `</tbody>`;
}

// ③ Claudeでの開発時間(目安)。data/dev-log.json(2026-12-31追加。GitHubの保存記録から毎晩計算)
let DEV = { days: {} };
const isRec = (v) => !!(v && (v.tasks || []).length);
const devMin = (v) => (!v ? 0 : isRec(v) ? v.recordedMinutes || 0 : v.estimatedMinutes || 0);
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + "分" : ""}` : `${m}分`);
async function loadDev() {
  try { const r = await fetch("../data/dev-log.json", { cache: "no-store" }); if (r.ok) DEV = await r.json(); } catch (e) { /* 無くても他は表示 */ }
  if (!DEV.days) DEV.days = {};
}
function renderDev(days, today, step) {
  // その日の値: 各タスクの開始・終了時刻の記録があれば「記録」、無ければ保存記録からの「目安」(2027-01-01追加)
  const mins = days.map((d) => devMin(DEV.days[d]));
  const total = mins.reduce((a, b) => a + b, 0);
  const workDays = mins.filter((m) => m > 0).length;
  const recDays = days.filter((d, i) => mins[i] > 0 && isRec(DEV.days[d])).length;
  document.getElementById("devTotal").innerHTML = `${esc(fmtMin(total))} <small>(開発した日 ${workDays}日: 記録${recDays}日・目安${workDays - recDays}日)</small>`;
  const max = Math.max(...mins, 60);
  document.getElementById("devChart").innerHTML = days.map((d, i) => {
    const v = DEV.days[d], future = d > today, m = mins[i];
    const rec = isRec(v);
    const lines = rec ? v.tasks.map((t) => `${(t.spans || []).length ? t.spans.map((sp) => `${sp.start}〜${sp.end}`).join("、") : `${t.start}〜${t.end}`} ${t.id || ""} ${t.title || ""}`).join("\n")
      : v && v.repos ? v.repos.map((r) => `${r.repo} ${r.first}〜${r.last}`).join("\n") : "";
    const tip = `${fmt(d)}\n${future ? "これから" : v ? `${fmtMin(m)}` + (rec ? "(記録)" : `(目安・保存${v.commitCount}回)`) + (lines ? "\n" + lines : "") : "記録なし"}`;
    return `<div class="day-col${future ? " future" : ""}" data-tip="${esc(tip)}" tabindex="0" aria-label="${esc(tip.replace(/\n/g, " "))}"><div class="day-bar${m ? "" : " zero"}${rec ? "" : " est"}" style="height:${Math.round((m / max) * 100)}%"></div></div>`;
  }).join("");
  document.getElementById("devAxis").innerHTML = document.getElementById("dayAxis").innerHTML;
  document.getElementById("devNote").textContent = `棒の高さ=その日の開発時間(一番長い日=${fmtMin(max)})。濃い棒=各タスクの作業時刻の記録(30分以上空いた時間は除き、重なる時間は1回だけ数える)、薄い棒=GitHubへの保存時刻から計算した目安(保存と保存の間が30分未満なら続けて作業、かたまりごとに15分を足す。保存しなかった調べもの・相談の時間は入らない)。`;
}

function initTip() {
  const tip = document.getElementById("tip");
  const show = (el, x, y) => { tip.textContent = el.dataset.tip; tip.hidden = false;
    const r = tip.getBoundingClientRect(); tip.style.left = Math.min(Math.max(8, x - r.width / 2), window.innerWidth - r.width - 8) + "px"; tip.style.top = Math.max(8, y - r.height - 12) + "px"; };
  ["dayChart", "devChart"].forEach((id) => {
    const chart = document.getElementById(id);
    chart.addEventListener("pointermove", (e) => { const c = e.target.closest(".day-col"); if (c) show(c, e.clientX, e.clientY); else tip.hidden = true; });
    chart.addEventListener("pointerleave", () => { tip.hidden = true; });
    chart.addEventListener("focusin", (e) => { const c = e.target.closest(".day-col"); if (c) { const r = c.getBoundingClientRect(); show(c, r.left + r.width / 2, r.top); } });
    chart.addEventListener("focusout", () => { tip.hidden = true; });
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  const toggle = document.getElementById("menuToggle"), sidebar = document.getElementById("sidebar");
  toggle.addEventListener("click", () => sidebar.classList.toggle("open"));
  document.addEventListener("click", (e) => { if (!sidebar.contains(e.target) && !toggle.contains(e.target)) sidebar.classList.remove("open"); });
  try { const p = localStorage.getItem(KEY_PERIOD); if (p === "week" || p === "month") S.period = p; } catch (e) {}
  document.querySelectorAll(".per-btn").forEach((b) => b.addEventListener("click", () => {
    S.period = b.dataset.p; S.offset = 0;
    try { localStorage.setItem(KEY_PERIOD, S.period); } catch (e) {}
    render();
  }));
  document.getElementById("prevBtn").addEventListener("click", () => { S.offset -= 1; render(); });
  document.getElementById("nextBtn").addEventListener("click", () => { if (S.offset < 0) { S.offset += 1; render(); } });
  document.getElementById("tableToggle").addEventListener("click", () => {
    const w = document.getElementById("tableWrap"); w.hidden = !w.hidden;
    document.getElementById("tableToggle").innerHTML = w.hidden ? '<i class="ti ti-table"></i> 表で見る' : '<i class="ti ti-table"></i> 表を閉じる';
  });
  initTip();
  try { await Promise.all([Routine.load(), loadDev()]); } catch (e) { showMsg("読み込みに失敗しました: " + e.message, "error"); }
  render();
});
