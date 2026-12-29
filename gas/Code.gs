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
var EVENT_MINUTES = 60;   // 予定の長さ(1時間)
var DONE_MARK = "✅";        // 完了時の予定名: ✅ + 予定名 + →完了(2026-12-29 ユーザー指定)
var DONE_SUFFIX = "→完了";

function doGet(e) {
  try {
    var f = readFile_();
    return json_({ ok: true, sha: f.sha, data: f.data });
  } catch (err) {
    return json_({ ok: false, error: "read_failed", message: String(err) });
  }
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
  var isSync = body.action === "syncCalendar";
  var pass = prop_("PASSPHRASE");
  if (!isSync && (!pass || body.passphrase !== pass)) return json_({ ok: false, error: "unauthorized" });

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
  var message;
  try {
    if (body.action === "add") {
      var t = body.task || {};
      var title = String(t.title || "").trim();
      if (!title) return json_({ ok: false, error: "invalid", message: "やることが空です" });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
      if (!/^\d{2}:\d{2}$/.test(t.time || "")) return json_({ ok: false, error: "invalid", message: "時間は必須です" });
      var task = {
        id: "t_" + new Date().getTime(),
        date: t.date, time: t.time, title: title,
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
      target.status = body.done ? "完了" : "未完了";
      target.completedAt = body.done ? new Date().toISOString() : null;
      if (target.calendarEventId) applyMark_(target, retitled);
      message = body.done ? "完了にしました" : "未完了に戻しました";
    } else if (body.action === "edit") {
      // やること・日付・時間の編集(2026-12-29 ユーザー依頼)。予定の名前と日時も合わせて直す
      var et = findTask_(data, body.id);
      if (!et) return json_({ ok: false, error: "not_found" });
      var nt = String(body.title || "").trim();
      if (!nt) return json_({ ok: false, error: "invalid", message: "やることが空です" });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || "")) return json_({ ok: false, error: "invalid", message: "日付が正しくありません" });
      if (!/^\d{2}:\d{2}$/.test(body.time || "")) return json_({ ok: false, error: "invalid", message: "時間は必須です" });
      et.title = nt; et.date = body.date; et.time = body.time;
      if (et.calendarEventId) {
        var eev = CalendarApp.getEventById(et.calendarEventId);
        if (!eev) { et.calendarEventId = null; et.calendarDoneMarked = false; }
        else {
          var st = new Date(et.date + "T" + et.time + ":00+09:00");
          retimed.push([eev, eev.getStartTime(), eev.getEndTime()]);
          eev.setTime(st, new Date(st.getTime() + EVENT_MINUTES * 60 * 1000));
          var oldT = eev.getTitle();
          var newT = et.status === "完了" ? doneTitle_(nt) : nt;
          if (newT !== oldT) { retitled.push([eev, oldT]); eev.setTitle(newT); }
          et.calendarDoneMarked = et.status === "完了";
        }
      }
      message = "変更しました";
    } else if (body.action === "syncCalendar") {
      var n = 0;
      data.tasks.forEach(function (x) {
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
    var newSha = writeFile_(data, f.sha, "明日やること: " + body.action + "(画面から)");
    return json_({ ok: true, message: message, sha: newSha, data: data });
  } catch (err) {
    // カレンダーだけ変わってJSONに残らない状態を防ぐ
    created.forEach(function (ev) { try { ev.deleteEvent(); } catch (e2) {} });
    retitled.forEach(function (p) { try { p[0].setTitle(p[1]); } catch (e3) {} });
    retimed.forEach(function (p) { try { p[0].setTime(p[1], p[2]); } catch (e4) {} });
    if (err && err.conflict) return json_({ ok: false, error: "conflict", message: "保存の直前に他から更新されました。読み込み直してください。" });
    return json_({ ok: false, error: "failed", message: String(err) });
  }
}

function createEvent_(task) {
  // スクリプトのタイムゾーンに頼らず、日本時間(+09:00)を明示して日時を作る
  var start = new Date(task.date + "T" + task.time + ":00+09:00");
  var end = new Date(start.getTime() + EVENT_MINUTES * 60 * 1000);
  var title = task.status === "完了" ? doneTitle_(task.title) : task.title;
  var ev = CalendarApp.getDefaultCalendar().createEvent(title, start, end);
  task.calendarDoneMarked = task.status === "完了";
  return ev;
}

function applyMark_(task, retitled) {
  var ev = CalendarApp.getEventById(task.calendarEventId);
  if (!ev) { task.calendarEventId = null; task.calendarDoneMarked = false; return; } // 予定が消されていた
  var done = task.status === "完了";
  var old = ev.getTitle();
  var base = baseTitle_(old);
  var next = done ? doneTitle_(base) : base;
  if (next !== old) { ev.setTitle(next); retitled.push([ev, old]); }
  task.calendarDoneMarked = done;
}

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

function apiUrl_() {
  return "https://api.github.com/repos/" + (prop_("GITHUB_REPO") || "gurii-gabreh/mirai-journal") + "/contents/" + FILE_PATH;
}

function headers_() {
  return { Authorization: "Bearer " + prop_("GITHUB_TOKEN"), Accept: "application/vnd.github+json" };
}

function readFile_() {
  var res = UrlFetchApp.fetch(apiUrl_() + "?ref=main", { method: "get", headers: headers_(), muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error("GitHub読み込み失敗 HTTP " + res.getResponseCode());
  var j = JSON.parse(res.getContentText());
  var text = Utilities.newBlob(Utilities.base64Decode(String(j.content).replace(/\n/g, ""))).getDataAsString("UTF-8");
  return { sha: j.sha, data: JSON.parse(text) };
}

function writeFile_(data, sha, message) {
  var payload = {
    message: message,
    content: Utilities.base64Encode(JSON.stringify(data, null, 2) + "\n", Utilities.Charset.UTF_8),
    sha: sha,
    branch: "main"
  };
  var res = UrlFetchApp.fetch(apiUrl_(), { method: "put", headers: headers_(), contentType: "application/json", payload: JSON.stringify(payload), muteHttpExceptions: true });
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
