// Mirai Journal「明日やること」用GAS(MJ-005、2026-12-27)
//
// 役目: 画面(pages/tasks.html)からの保存を受けて、GitHubの data/tomorrow-tasks.json に書き込み、
//       同時にGoogleカレンダー(既定のカレンダー)へ予定を作る/完了時は予定名を「✅予定名→完了」にする(戻すと元の名前)。
// 鍵: 合言葉(PASSPHRASE)とGitHubトークン(GITHUB_TOKEN)はスクリプトプロパティにだけ置く。
//     このファイルには書かない(公開リポジトリのため)。
// 教訓: CL-053(日本語の文字化け)→ 読み・書き・受信の3か所でUTF-8を明示。
//       CL-072(複数端末の上書き)→ 画面が読んだ時点の版(sha)と一致するときだけ書き込む。
// 根拠(公式): CalendarApp.createEvent(title,start,end)/CalendarEvent.setTitle/getId/deleteEvent、
//       CalendarEvent.setTime/getStartTime/getEndTime、GitHub Contents API(更新にsha必須・不一致は409)。

var FILE_PATH = "data/tomorrow-tasks.json";
var JOURNAL_PATH = "data/journals.json";   // ジャーナル入力(2026-12-29追加)
var PROFILE_PATH = "data/profile.json";    // ルーティン一覧(routineItems、2026-12-29追加)
var ROUTINE_LOG_PATH = "data/routine-log.json";  // ルーティンの毎日の○×(2026-12-30追加)
var EVENT_MINUTES = 60;   // 予定の長さ(1時間)
var DONE_MARK = "✅";        // 完了時の予定名: ✅ + 予定名 + →完了(2026-12-29 ユーザー指定)
var DONE_SUFFIX = "→完了";
var APP_CAL_NAME = "ジャーナルタスク";  // アプリ専用のGoogleカレンダー(2026-12-31 ユーザー指定: 名前「ジャーナルタスク」、色は黄色)

function doGet(e) {
  if (e && e.parameter && e.parameter.action === "calendarCheck") return calendarCheck_();
  if (e && e.parameter && e.parameter.action === "routine") return routineGet_();
  try {
    var f = readFile_();
    // ページを開いたとき、カレンダー側で削除された予定のタスクを「削除」にする(2026-12-30 ユーザー指定)
    var n = markCalendarDeleted_(f.data);
    var sha = f.sha;
    if (n) sha = writeFile_(f.data, f.sha, "明日やること: カレンダー側で削除された" + n + "件を「削除」に(ページを開いたとき)");
    return json_({ ok: true, sha: sha, data: f.data, deletedNow: n });
  } catch (err) {
    if (err && err.conflict) { try { var f2 = readFile_(); return json_({ ok: true, sha: f2.sha, data: f2.data, deletedNow: 0 }); } catch (e3) {} }
    return json_({ ok: false, error: "read_failed", message: String(err) });
  }
}

// カレンダー側で削除された予定を持つタスクを「削除」にする(作り直さない)。変えた件数を返す
function markCalendarDeleted_(data) {
  var n = 0;
  (data.tasks || []).forEach(function (x) {
    if (x.status === "削除" || !x.calendarEventId) return;
    if (!getLiveEvent_(x.calendarEventId)) { markDeleted_(x, "calendar"); n++; }
  });
  return n;
}

function markDeleted_(task, by) {
  task.statusBeforeDelete = task.status;
  task.status = "削除";
  task.deletedBy = by;            // "calendar"(カレンダー側で削除)/"app"(アプリで削除)/"room"(ルームで削除)
  task.deletedAt = new Date().toISOString();
  task.calendarEventId = null;
  task.calendarDoneMarked = false;
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse(Utilities.newBlob(e.postData.getBytes()).getDataAsString("UTF-8"));
  } catch (err) {
    return json_({ ok: false, error: "bad_request" });
  }
  // 「カレンダーに更新(syncCalendar)」だけは合言葉なしで受け付ける(2026-12-29 ユーザー承認)。
  // GitHubのJSONの内容どおりにカレンダーを合わせるだけで、JSONの中身は変えられないため。
  // ジャーナル専用ルームから追加した直後に呼び出す(ルームには合言葉を渡せない: GASはリクエストのヘッダーを読めない)。
  if (body.action === "selfTest") return selfTest_(body);
  var isSync = body.action === "syncCalendar";
  var pass = prop_("PASSPHRASE");
  if (!isSync && (!pass || body.passphrase !== pass)) return json_({ ok: false, error: "unauthorized" });

  if (body.action === "addJournal") return addJournal_(body);
  if (body.action === "saveRoutine") return saveRoutine_(body);
  if (body.action === "setRoutine") return setRoutine_(body);

  var f;
  try { f = readFile_(); } catch (err) { return json_({ ok: false, error: "read_failed", message: String(err) }); }
  if (!isSync && body.baseSha !== f.sha) {
    return json_({ ok: false, error: "conflict", message: "他の端末かルームで更新されています。読み込み直してください。", sha: f.sha, data: f.data });
  }

  var data = f.data;
  data.tasks = data.tasks || [];
  var created = [];   // 書き込み失敗時に取り消す予定
  var retitled = [];  // 書き込み失敗時に元へ戻す予定名 [event, oldTitle]
  var retimed = [];   // 書き込み失敗時に元へ戻す予定の日時 [event, oldStart, oldEnd]
  var afterWrite = []; // JSONの書き込みが成功してから行う処理(予定の削除)
  var message;
  try {
    if (body.action === "add") {
      var t = body.task || {};
      var title = String(t.title || "").trim();
      if (!title) return json_({ ok: false, error: "invalid", message: "やることが空です" });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
      if (!validTime_(t.time)) return json_({ ok: false, error: "invalid", message: "時間の形が正しくありません" });
      var task = {
        id: newTaskId_(),
        date: t.date, time: t.time || "", title: title,
        status: "未完了",
        calendarEventId: null, calendarDoneMarked: false,
        source: "screen",
        createdAt: new Date().toISOString(), completedAt: null
      };
      var ev = createEvent_(task); created.push(ev);
      task.calendarEventId = ev.getId();
      data.tasks.push(task);
      message = "保存してカレンダーに登録しました";
    } else if (body.action === "setStatus") {
      var target = findTask_(data, body.id);
      if (!target) return json_({ ok: false, error: "not_found" });
      if (target.status === "削除") return json_({ ok: false, error: "invalid", message: "削除されたタスクです。「元に戻す」を使ってください" });
      target.status = body.done ? "完了" : "未完了";
      target.completedAt = body.done ? new Date().toISOString() : null;
      message = body.done ? "完了にしました" : "未完了に戻しました";
      if (target.calendarEventId && !applyMark_(target, retitled)) { markDeleted_(target, "calendar"); message = "カレンダー側で予定が削除されていたため、このタスクを「削除」にしました"; }
      else if (!target.calendarEventId) { var rev = createEvent_(target); created.push(rev); target.calendarEventId = rev.getId(); }
    } else if (body.action === "edit") {
      // やること・日付・時間の編集(2026-12-29 ユーザー依頼)。予定の名前と日時も合わせて直す
      var et = findTask_(data, body.id);
      if (!et) return json_({ ok: false, error: "not_found" });
      var nt = String(body.title || "").trim();
      if (!nt) return json_({ ok: false, error: "invalid", message: "やることが空です" });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
      if (!validTime_(body.time)) return json_({ ok: false, error: "invalid", message: "時間の形が正しくありません" });
      if (et.status === "削除") return json_({ ok: false, error: "invalid", message: "削除されたタスクです。「元に戻す」を使ってください" });
      et.title = nt; et.date = body.date; et.time = body.time || "";
      var editDeleted = false;
      if (et.calendarEventId) {
        var eev = getLiveEvent_(et.calendarEventId);
        if (!eev) { markDeleted_(et, "calendar"); editDeleted = true; }
        else {
          retimed.push(eev.isAllDayEvent() ? [eev, null, null, eev.getAllDayStartDate()] : [eev, eev.getStartTime(), eev.getEndTime()]);
          setEventTime_(eev, et);
          var oldT = eev.getTitle();
          var newT = et.status === "完了" ? doneTitle_(nt) : nt;
          if (newT !== oldT) { retitled.push([eev, oldT]); eev.setTitle(newT); }
          et.calendarDoneMarked = et.status === "完了";
        }
      }
      if (!et.calendarEventId && !editDeleted) { var nev = createEvent_(et); created.push(nev); et.calendarEventId = nev.getId(); }
      message = editDeleted ? "カレンダー側で予定が削除されていたため、このタスクを「削除」にしました(内容の変更は保存済み)" : "変更しました";
    } else if (body.action === "delete") {
      // アプリで削除(2026-12-30 ユーザー指定): 「削除」状態で残し、カレンダーの予定も消す(予定はJSONの書き込みが成功してから消す)
      var dt = findTask_(data, body.id);
      if (!dt) return json_({ ok: false, error: "not_found" });
      if (dt.status === "削除") return json_({ ok: true, message: "すでに削除されています", sha: f.sha, data: data });
      var dev = dt.calendarEventId ? getLiveEvent_(dt.calendarEventId) : null;
      markDeleted_(dt, "app");
      if (dev) afterWrite.push(function () { dev.deleteEvent(); });
      message = "削除しました" + (dev ? "(カレンダーの予定も削除)" : "");
    } else if (body.action === "restore") {
      // 元に戻す: 削除前の状態(なければ未完了)に戻し、カレンダーに予定を作り直す
      var rt = findTask_(data, body.id);
      if (!rt) return json_({ ok: false, error: "not_found" });
      if (rt.status !== "削除") return json_({ ok: true, message: "削除されていないタスクです", sha: f.sha, data: data });
      rt.status = rt.statusBeforeDelete === "完了" ? "完了" : "未完了";
      delete rt.statusBeforeDelete; delete rt.deletedBy; delete rt.deletedAt;
      var rev2 = createEvent_(rt); created.push(rev2); rt.calendarEventId = rev2.getId();
      message = "元に戻しました(カレンダーに予定を作り直しました)";
    } else if (body.action === "syncCalendar") {
      var n = 0;
      data.tasks.forEach(function (x) {
        if (x.status === "削除") {
          // ルーム等で「削除」にされたタスクの予定が残っていれば消す(書き込み成功後)
          var lv = x.calendarEventId ? getLiveEvent_(x.calendarEventId) : null;
          if (lv) { afterWrite.push(function () { lv.deleteEvent(); }); x.calendarEventId = null; x.calendarDoneMarked = false; if (!x.deletedAt) { x.deletedAt = new Date().toISOString(); x.deletedBy = x.deletedBy || "room"; } n++; }
          return;
        }
        // カレンダー側で削除された予定は、作り直さずタスクを「削除」にする(2026-12-30 仕様変更)
        var fl = x.calendarEventId ? findLive_(x.calendarEventId) : null;
        if (x.calendarEventId && !fl) { markDeleted_(x, "calendar"); n++; return; }
        if (fl && fl.legacy) {
          // 既定のカレンダーにある予定を専用カレンダー「ジャーナルタスク」へ移す(2026-12-31 ユーザー指定「移して」)。元の予定は書き込み成功後に消す
          var oldEv = fl.ev;
          var mv = createEvent_(x); created.push(mv);
          x.calendarEventId = mv.getId();
          afterWrite.push(function () { oldEv.deleteEvent(); });
          n++; return;
        }
        if (!x.calendarEventId) {
          var ev2 = createEvent_(x); created.push(ev2);
          x.calendarEventId = ev2.getId(); x.calendarDoneMarked = false; n++;
        }
        if ((x.status === "完了") !== !!x.calendarDoneMarked) { applyMark_(x, retitled); n++; }
      });
      if (n === 0) return json_({ ok: true, message: "反映するものはありませんでした", sha: f.sha, data: data });
      message = "カレンダーに更新しました(" + n + "件)";
    } else {
      return json_({ ok: false, error: "bad_action" });
    }
    var newSha = writeFile_(data, f.sha, "明日やること: " + body.action + (isSync && !body.passphrase ? "(ルーム等から同期)" : "(画面から)"));
    var failed = 0;
    afterWrite.forEach(function (fn) { try { fn(); } catch (e7) { failed++; } });
    if (failed) message += "(カレンダーの予定" + failed + "件を消せませんでした。カレンダー側で消してください)";
    return json_({ ok: true, message: message, sha: newSha, data: data });
  } catch (err) {
    // カレンダーだけ変わってJSONに残らない状態を防ぐ
    created.forEach(function (ev) { try { ev.deleteEvent(); } catch (e2) {} });
    retitled.forEach(function (p) { try { p[0].setTitle(p[1]); } catch (e3) {} });
    retimed.forEach(function (p) { try { if (p[3]) p[0].setAllDayDate(p[3]); else p[0].setTime(p[1], p[2]); } catch (e4) {} });
    if (err && err.conflict) return json_({ ok: false, error: "conflict", message: "保存の直前に他から更新されました。読み込み直してください。" });
    return json_({ ok: false, error: "failed", message: String(err) });
  }
}

// 時間は空でも可(2026-12-29 ユーザー依頼)。空なら終日の予定(CalendarApp.createAllDayEvent / CalendarEvent.setAllDayDate)。
function validTime_(t) { return !t || /^([01]\d|2[0-3]):[0-5]\d$/.test(t); }

function setEventTime_(ev, task) {
  if (!task.time) { ev.setAllDayDate(new Date(task.date + "T00:00:00+09:00")); return; }
  var st = new Date(task.date + "T" + task.time + ":00+09:00");
  ev.setTime(st, new Date(st.getTime() + EVENT_MINUTES * 60 * 1000));
}

function createEvent_(task) {
  // スクリプトのタイムゾーンに頼らず、日本時間(+09:00)を明示して日時を作る
  var title = task.status === "完了" ? doneTitle_(task.title) : task.title;
  var cal = appCal_();
  var ev;
  if (!task.time) {
    ev = cal.createAllDayEvent(title, new Date(task.date + "T00:00:00+09:00"));
  } else {
    var start = new Date(task.date + "T" + task.time + ":00+09:00");
    ev = cal.createEvent(title, start, new Date(start.getTime() + EVENT_MINUTES * 60 * 1000));
  }
  task.calendarDoneMarked = task.status === "完了";
  return ev;
}

function applyMark_(task, retitled) {
  var ev = getLiveEvent_(task.calendarEventId);
  if (!ev) return false; // カレンダー側で削除されていた(呼び出し側で「削除」にする)
  var done = task.status === "完了";
  var old = ev.getTitle();
  var base = baseTitle_(old);
  var next = done ? doneTitle_(base) : base;
  if (next !== old) { ev.setTitle(next); retitled.push([ev, old]); }
  task.calendarDoneMarked = done;
  return true;
}

// ジャーナル入力(2026-12-29 ユーザー依頼「ジャーナルは手で入力もできるように」)。
// 手入力ひな形と同じ項目(日付・本文・習慣の○×・関連する目標)を data/journals.json に保存する。
// 同じ日の記録があれば、その記録の日報欄(dailyReport)の末尾に追記する(ユーザー選択)。分析は後でジャーナル専用ルームで行う。
// 毎回最新のファイルを読んでから追記するので、他の端末・ルームの記録を消さない(書き込み直前に更新されたら409で中止)。
function addJournal_(body) {
  var text = String(body.body || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
  var habits = (body.habits || []).filter(function (h) { return h && String(h.name || "").trim(); })
    .map(function (h) { return { name: String(h.name).trim(), done: !!h.done }; });
  // 明日やること(2026-12-29): ジャーナルの日付の翌日のタスクとして、タスク入力とカレンダーにも登録する
  var tomorrow = (body.tomorrowTasks || []).filter(function (t) { return t && String(t.title || "").trim(); })
    .map(function (t) { return { title: String(t.title).trim().slice(0, 100), time: t.time || "" }; });
  for (var k = 0; k < tomorrow.length; k++) if (!validTime_(tomorrow[k].time)) return json_({ ok: false, error: "invalid", message: "明日やることの時間の形が正しくありません" });
  if (!text && !habits.some(function (h) { return h.done; }) && !tomorrow.length) return json_({ ok: false, error: "invalid", message: "どれか1つは入力してください" });
  var goalIds = (body.goalIds || []).map(String);
  try {
    var f = readFile_(JOURNAL_PATH);
    var data = f.data;
    data.entries = data.entries || [];
    var entry = null;
    for (var i = 0; i < data.entries.length; i++) {
      if (String(data.entries[i].date || "").slice(0, 10) === body.date) { entry = data.entries[i]; break; }
    }
    var message;
    if (entry) {
      if (text) entry.dailyReport = entry.dailyReport ? entry.dailyReport + "\n\n" + text : text;
      entry.habits = entry.habits || [];
      habits.forEach(function (h) {
        var found = null;
        entry.habits.forEach(function (x) { if (x.name === h.name) found = x; });
        if (found) found.done = h.done; else entry.habits.push(h);
      });
      entry.goalIds = entry.goalIds || [];
      goalIds.forEach(function (g) { if (entry.goalIds.indexOf(g) < 0) entry.goalIds.push(g); });
      message = "同じ日の記録に追記しました";
    } else {
      entry = {
        id: "j_" + Math.floor(new Date().getTime() / 1000),
        date: body.date + "T00:00:00+09:00",
        source: "manual",
        rawTranscript: null,
        dailyReport: text || null,
        sourceJournalId: null,
        goalIds: goalIds,
        habits: habits,
        analysis: null
      };
      data.entries.push(entry);
      message = "保存しました(分析はジャーナル専用ルームで行います)";
    }
    data.updatedAt = new Date().toISOString();
    writeFile_(data, f.sha, "ジャーナル入力: " + body.date + "(画面から、記録元: 手入力)", JOURNAL_PATH);
  } catch (err) {
    if (err && err.conflict) return json_({ ok: false, error: "conflict", message: "保存の直前に他から更新されました。もう一度保存してください。" });
    return json_({ ok: false, error: "failed", message: String(err) });
  }
  // 今日やったこと(habits)をルーティンの記録にも反映(タスク入力と連動、2026-12-30)
  var logNote = "";
  if (habits.length) {
    try { mergeRoutineLog_(body.date, habits); } catch (e6) { logNote = "(ルーティンの記録への反映に失敗: " + String(e6) + ")"; }
  }
  message += logNote;
  if (!tomorrow.length) return json_({ ok: true, message: message, entry: entry });
  // ジャーナルは保存済み。続けて明日やることをタスクに登録(失敗したら作った予定を消し、ジャーナルだけ保存済みと伝える)
  var nextDay = new Date(Date.parse(body.date + "T00:00:00Z") + 24 * 3600 * 1000).toISOString().slice(0, 10);
  var created = [];
  try {
    var tf = readFile_();
    tf.data.tasks = tf.data.tasks || [];
    var base = new Date().getTime();
    tomorrow.forEach(function (t, i) {
      var task = { id: newTaskId_(), date: nextDay, time: t.time, title: t.title, status: "未完了",
        calendarEventId: null, calendarDoneMarked: false, source: "journal",
        createdAt: new Date().toISOString(), completedAt: null };
      var ev = createEvent_(task); created.push(ev);
      task.calendarEventId = ev.getId();
      tf.data.tasks.push(task);
    });
    writeFile_(tf.data, tf.sha, "明日やること: ジャーナル入力(" + body.date + ")から" + tomorrow.length + "件を" + nextDay + "に追加", FILE_PATH);
    return json_({ ok: true, message: message + "。明日やること" + tomorrow.length + "件をタスクとカレンダーに登録しました", entry: entry });
  } catch (err2) {
    created.forEach(function (ev) { try { ev.deleteEvent(); } catch (e5) {} });
    return json_({ ok: false, error: "tasks_failed", message: "ジャーナルは保存しましたが、明日やることのタスク登録に失敗しました(" + (err2 && err2.conflict ? "他から更新されたため" : String(err2)) + ")。タスク入力ページから追加してください。" });
  }
}


// 「いつもやること」一覧の保存(2026-12-29 ユーザー依頼: ジャーナル入力のヘッダーの設定から自由に追加し、保存データにも反映)。
// profile.json の routineItems だけを書き換え、ほかの項目は最新のファイルのまま残す。
function saveRoutine_(body) {
  var seen = {}, items = [];
  (body.items || []).forEach(function (x) {
    var t = String(x == null ? "" : x).trim().slice(0, 40);
    if (t && !seen[t]) { seen[t] = true; items.push(t); }
  });
  if (items.length > 50) return json_({ ok: false, error: "invalid", message: "50件までにしてください" });
  try {
    var f = readFile_(PROFILE_PATH);
    f.data.routineItems = items;
    writeFile_(f.data, f.sha, "ルーティン(routineItems)を更新(画面から)", PROFILE_PATH);
    return json_({ ok: true, message: "ルーティンを保存しました", items: items });
  } catch (err) {
    if (err && err.conflict) return json_({ ok: false, error: "conflict", message: "保存の直前に他から更新されました。もう一度保存してください。" });
    return json_({ ok: false, error: "failed", message: String(err) });
  }
}

// 確認用の読み取り(2026-12-30 ユーザー依頼「Bやって」: カレンダーに予定が見えない原因調査)。
// 既定のカレンダー(GASを公開したアカウント)の情報と、各タスクの予定が見つかるか・予定名・日時を返す。何も書き換えない。
// メールアドレスは一部を伏せる(このURLは合言葉なしで読めるため)。タスク以外の予定の中身は返さない。
function calendarCheck_() {
  try {
    var cal = appCal_();
    var owner = String(CalendarApp.getDefaultCalendar().getId());
    var info = { name: cal.getName(), color: cal.getColor(), owner: owner.replace(/^(.{2})[^@]*(@.*)$/, "$1***$2"), timeZone: cal.getTimeZone(), hidden: cal.isHidden(), selected: cal.isSelected() };
    var f = readFile_();
    var tasks = (f.data.tasks || []).map(function (t) {
      var r = { id: t.id, title: t.title, date: t.date, time: t.time, status: t.status, calendarEventId: t.calendarEventId, found: false };
      if (!t.calendarEventId) return r;
      var raw = appCal_().getEventById(t.calendarEventId) || CalendarApp.getEventById(t.calendarEventId);
      r.gettableById = !!raw;  // 削除済みでも取れてしまうかの参考情報
      var fl = findLive_(t.calendarEventId);
      if (!fl) return r;
      var ev = fl.ev;
      r.found = true;
      r.calendar = fl.legacy ? "既定のカレンダー(未移行)" : APP_CAL_NAME;
      r.eventTitle = ev.getTitle();
      r.allDay = ev.isAllDayEvent();
      r.eventStart = (r.allDay ? ev.getAllDayStartDate() : ev.getStartTime()).toISOString();
      return r;
    });
    return json_({ ok: true, calendar: info, tasks: tasks });
  } catch (err) {
    return json_({ ok: false, error: "check_failed", message: String(err) });
  }
}

// カレンダーに「本当にある」予定だけを返す(2026-12-30)。
// 実際の確認で、カレンダー側で削除した予定も CalendarApp.getEventById では取れてしまった(確認機能の結果、12/30)。
// そこで、その予定の日の前後の予定一覧(Calendar.getEvents)に入っているかで、削除されていないかを確かめる。
// アプリ専用のカレンダー「ジャーナルタスク」を返す。無ければ黄色で作る(公式 CalendarApp.createCalendar(name, {color}))
var appCalCache_ = null;
function appCal_() {
  if (appCalCache_) return appCalCache_;
  var list = CalendarApp.getCalendarsByName(APP_CAL_NAME);
  appCalCache_ = list.length ? list[0] : CalendarApp.createCalendar(APP_CAL_NAME, { color: CalendarApp.Color.YELLOW });
  // 作成したカレンダーはUTCになっていた(2026-12-31、確認機能で実測)。終日の予定の日付がずれないよう日本時間にそろえる(公式 Calendar.setTimeZone)
  if (appCalCache_.getTimeZone() !== "Asia/Tokyo") appCalCache_.setTimeZone("Asia/Tokyo");
  return appCalCache_;
}

// 予定が「本当にある」か調べる。専用カレンダー→(移す前の)既定のカレンダーの順に探す。
// getEventByIdは削除済みの予定も返すため、その日の前後の予定一覧(getEvents)に入っているかで確かめる(CL-074)。
// 戻り値: {ev, legacy(既定のカレンダーにある=まだ移していない)} または null
function findLive_(id) {
  if (!id) return null;
  var cals = [appCal_(), CalendarApp.getDefaultCalendar()];
  var day = 24 * 3600 * 1000;
  for (var c = 0; c < cals.length; c++) {
    var ev = cals[c].getEventById(id);
    if (!ev) continue;
    var start;
    try { start = ev.isAllDayEvent() ? ev.getAllDayStartDate() : ev.getStartTime(); } catch (e) { continue; }
    var list = cals[c].getEvents(new Date(start.getTime() - day), new Date(start.getTime() + 2 * day));
    for (var i = 0; i < list.length; i++) if (list[i].getId() === id) return { ev: ev, legacy: c === 1 };
  }
  return null;
}

function getLiveEvent_(id) { var f = findLive_(id); return f ? f.ev : null; }

// 本物のカレンダーを使った自動テスト(2026-12-30 ユーザー依頼「テストしてから報告」)。
// テスト用の鍵(スクリプトプロパティ TEST_KEY)が合うときだけ動く。テスト用の予定を作って読み戻し、
// 名前・日時・終日・✅・削除の見分けを確かめ、最後に必ず消す。GitHubのデータには触らない。
function selfTest_(body) {
  var key = prop_("TEST_KEY");
  if (!key || body.testKey !== key) return json_({ ok: false, error: "unauthorized" });
  var results = [];
  var add = function (name, ok, detail) { results.push({ name: name, ok: !!ok, detail: detail || "" }); };
  var ev = null;
  var cal = appCal_();
  var base = new Date(Date.now() + 7 * 24 * 3600 * 1000);       // 7日後(日本時間)の日付で試す
  var ymd = new Date(base.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  var task = { title: "【テスト】Mirai Journal 自動テスト", date: ymd, time: "23:00", status: "未完了" };
  try {
    ev = createEvent_(task);
    var id = ev.getId();
    add("予定を作れる", !!id, id);
    add("予定は「" + APP_CAL_NAME + "」カレンダーに作られる", !!appCal_().getEventById(id) && !CalendarApp.getDefaultCalendar().getEventById(id));
    add("カレンダーのタイムゾーンが日本時間", appCal_().getTimeZone() === "Asia/Tokyo", appCal_().getTimeZone());
    add("作った予定がカレンダーにある", !!getLiveEvent_(id));
    var st = ev.getStartTime();
    add("開始が日本時間23:00", st.toISOString() === new Date(ymd + "T23:00:00+09:00").toISOString(), st.toISOString());
    task.status = "完了"; applyMark_(Object.assign(task, { calendarEventId: id }), []);
    add("完了で予定名が「✅〇〇→完了」", cal.getEvents(st, new Date(st.getTime() + 3600000)).some(function (e) { return e.getId() === id && e.getTitle() === doneTitle_(task.title); }), ev.getTitle());
    task.time = "21:30"; setEventTime_(ev, task);
    add("時間を変えられる(21:30)", ev.getStartTime().toISOString() === new Date(ymd + "T21:30:00+09:00").toISOString(), ev.getStartTime().toISOString());
    task.time = ""; setEventTime_(ev, task);
    add("終日の予定にできる", ev.isAllDayEvent() && !!getLiveEvent_(id));
    // 終日の予定の日付: getStartTime()はカレンダーのタイムゾーンでのその日の0時(公式)。日本時間の0時と一致すること
    add("終日の予定が正しい日付(日本時間)", ev.getStartTime().toISOString() === new Date(ymd + "T00:00:00+09:00").toISOString(), ev.getStartTime().toISOString());
    task.time = "22:00"; setEventTime_(ev, task);
    add("終日から時間ありに戻せる", !ev.isAllDayEvent() && ev.getStartTime().toISOString() === new Date(ymd + "T22:00:00+09:00").toISOString());
    ev.deleteEvent(); var deleted = ev; ev = null;
    add("削除した予定は「無い」と判断できる", !getLiveEvent_(id), "getEventByIdで取れるか: " + !!appCal_().getEventById(id));
  } catch (err) {
    add("途中でエラー", false, String(err));
  } finally {
    if (ev) { try { ev.deleteEvent(); } catch (e2) {} }
  }
  return json_({ ok: results.every(function (r) { return r.ok; }), results: results });
}

// ルーティンの記録(2026-12-30 ユーザー依頼: タスク入力でもチェック、ジャーナルと両方向で連動、週・月で集計)。
// 記録は data/routine-log.json の days[日付][名前] = true/false の1か所にまとめる。毎回最新を読んでから書く。
function mergeRoutineLog_(date, list) {
  var f = readFile_(ROUTINE_LOG_PATH);
  f.data.days = f.data.days || {};
  var day = f.data.days[date] || {};
  list.forEach(function (h) { day[h.name] = !!h.done; });
  f.data.days[date] = day;
  writeFile_(f.data, f.sha, "ルーティン: " + date + " " + list.map(function (h) { return h.name + (h.done ? "○" : "×"); }).join(" "), ROUTINE_LOG_PATH);
  return day;
}

function setRoutine_(body) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
  var name = String(body.name || "").trim();
  if (!name) return json_({ ok: false, error: "invalid", message: "ルーティン名が空です" });
  try {
    var day = mergeRoutineLog_(body.date, [{ name: name, done: !!body.done }]);
    return json_({ ok: true, message: name + "を" + (body.done ? "○" : "×") + "にしました", date: body.date, day: day });
  } catch (err) {
    if (err && err.conflict) return json_({ ok: false, error: "conflict", message: "保存の直前に他から更新されました。もう一度チェックしてください。" });
    return json_({ ok: false, error: "failed", message: String(err) });
  }
}

// ルーティン一覧と記録をまとめて返す(読み取りのみ、合言葉不要。中身は公開リポジトリと同じ)
function routineGet_() {
  try {
    var p = readFile_(PROFILE_PATH), l = readFile_(ROUTINE_LOG_PATH);
    return json_({ ok: true, items: p.data.routineItems || [], days: l.data.days || {} });
  } catch (err) {
    return json_({ ok: false, error: "read_failed", message: String(err) });
  }
}

// タスクID: 時刻(ミリ秒)+乱数(同じミリ秒に複数追加しても重ならないように、2026-12-31)
function newTaskId_() { return "t_" + new Date().getTime() + "_" + Math.floor(Math.random() * 1e6); }

function doneTitle_(title) { return DONE_MARK + title + DONE_SUFFIX; }

// 予定名から完了の印を外す(旧形式「✅予定名」にも対応)
function baseTitle_(title) {
  var t = title;
  if (t.indexOf(DONE_MARK) === 0) t = t.slice(DONE_MARK.length);
  if (t.length >= DONE_SUFFIX.length && t.slice(-DONE_SUFFIX.length) === DONE_SUFFIX) t = t.slice(0, -DONE_SUFFIX.length);
  return t;
}

function findTask_(data, id) {
  for (var i = 0; i < data.tasks.length; i++) if (data.tasks[i].id === id) return data.tasks[i];
  return null;
}

function apiUrl_(path) {
  return "https://api.github.com/repos/" + (prop_("GITHUB_REPO") || "gurii-gabreh/mirai-journal") + "/contents/" + (path || FILE_PATH);
}

function headers_() {
  return { Authorization: "Bearer " + prop_("GITHUB_TOKEN"), Accept: "application/vnd.github+json" };
}

function readFile_(path) {
  var res = UrlFetchApp.fetch(apiUrl_(path) + "?ref=main", { method: "get", headers: headers_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error("GitHub読み込み失敗 HTTP " + res.getResponseCode());
  var j = JSON.parse(res.getContentText());
  var text = Utilities.newBlob(Utilities.base64Decode(String(j.content).replace(/\n/g, ""))).getDataAsString("UTF-8");
  return { sha: j.sha, data: JSON.parse(text) };
}

function writeFile_(data, sha, message, path) {
  var payload = {
    message: message,
    content: Utilities.base64Encode(JSON.stringify(data, null, 2) + "\n", Utilities.Charset.UTF_8),
    sha: sha,
    branch: "main"
  };
  var res = UrlFetchApp.fetch(apiUrl_(path), { method: "put", headers: headers_(), contentType: "application/json", payload: JSON.stringify(payload), muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 409) { var c = new Error("conflict"); c.conflict = true; throw c; }
  if (code !== 200 && code !== 201) throw new Error("GitHub書き込み失敗 HTTP " + code + " " + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText()).content.sha;
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 初回だけGASエディタで実行: カレンダーと外部通信の許可画面を出すため
function authorizeOnce() {
  CalendarApp.getDefaultCalendar();
  UrlFetchApp.fetch("https://api.github.com/", { muteHttpExceptions: true });
}
