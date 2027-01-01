#!/usr/bin/env python3
"""Claudeでの開発時間(目安)を GitHub の保存記録(コミット)から計算し、data/dev-log.json へ書き込む。

使い方:
  python3 scripts/dev_log.py --date 2026-12-30                # 1日分(JST)
  python3 scripts/dev_log.py --from 2026-12-01 --to 2026-12-30 # 期間をまとめて(過去分の埋め戻し)
  python3 scripts/dev_log.py --date 2026-12-30 --rooms rooms.json
      rooms.json = [{"title": "ルーム名", "summary": "一行要約", "lastUpdatedAt": "ISO8601"}, ...]
      (毎晩の定期処理が list_sessions の結果から作って渡す。省略時は既存の rooms を残す)

計算のしかた(2026-12-31 ユーザー承認の案):
  - 対象: gurii-gabreh のリポジトリへの、Claude が作ったコミット(author-email: noreply@anthropic.com)と
    本人名義のコミット。サイトの画面からの保存「(画面から)」・bot・毎晩の定期処理の記録コミットは除く。
  - 保存と保存の間が GAP_MIN 分未満なら続けて作業していたとみなし、1つのかたまりにする。
  - 最初の保存より前の作業時間は取れないので、かたまりごとに PAD_MIN 分を足す。
  - あくまで目安(保存しなかった調べもの・相談だけの時間は入らない)。
必要なもの: gh CLI(認証済み)。
"""
import argparse, datetime as dt, json, subprocess, sys, time, os

GAP_MIN = 30  # 2027-01-02 60→30(ユーザー指示「30分以上で除外」)
PAD_MIN = 15
OWNER = "gurii-gabreh"
JST = dt.timezone(dt.timedelta(hours=9))
EXCLUDE_IN_MSG = ["(画面から)", "日次ログ", "ルーム日次記録", "各アプリ作成:", "chore:"]
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "data", "dev-log.json")


def search(q):
    items, page = [], 1
    while page <= 10:
        r = subprocess.run(["gh", "api", "-X", "GET", "search/commits", "-f", "q=" + q,
                            "-f", "per_page=100", "-f", "page=%d" % page],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit("GitHub検索に失敗: " + r.stderr.strip()[:300])
        d = json.loads(r.stdout)
        items += d.get("items", [])
        if len(d.get("items", [])) < 100:
            break
        page += 1
        time.sleep(2)
    return items


def day_commits(day):
    start = dt.datetime.combine(day, dt.time(0, 0), JST).astimezone(dt.timezone.utc)
    end = start + dt.timedelta(days=1) - dt.timedelta(seconds=1)
    rng = "committer-date:%s..%s" % (start.strftime("%Y-%m-%dT%H:%M:%SZ"), end.strftime("%Y-%m-%dT%H:%M:%SZ"))
    seen, out = set(), []
    for q in ("author-email:noreply@anthropic.com user:%s %s" % (OWNER, rng),
              "author:%s user:%s %s" % (OWNER, OWNER, rng)):
        for it in search(q):
            if it["sha"] in seen:
                continue
            seen.add(it["sha"])
            c = it["commit"]
            msg = c["message"].split("\n")[0].strip()
            name = (c["author"].get("name") or "") + (c["committer"].get("name") or "")
            if "[bot]" in name or any(x in msg for x in EXCLUDE_IN_MSG):
                continue
            t = dt.datetime.fromisoformat(c["committer"]["date"].replace("Z", "+00:00")).astimezone(JST)
            out.append({"repo": it["repository"]["name"], "t": t, "msg": msg})
        time.sleep(2)
    return sorted(out, key=lambda x: x["t"])


def summarize(commits):
    if not commits:
        return {"commitCount": 0, "estimatedMinutes": 0, "sessions": [], "repos": []}
    blocks, cur = [], [commits[0]]
    for c in commits[1:]:
        if (c["t"] - cur[-1]["t"]).total_seconds() < GAP_MIN * 60:
            cur.append(c)
        else:
            blocks.append(cur); cur = [c]
    blocks.append(cur)
    sessions, total = [], 0
    for b in blocks:
        m = int((b[-1]["t"] - b[0]["t"]).total_seconds() // 60) + PAD_MIN
        total += m
        sessions.append({"start": (b[0]["t"] - dt.timedelta(minutes=PAD_MIN)).strftime("%H:%M"),
                         "end": b[-1]["t"].strftime("%H:%M"), "minutes": m, "commits": len(b)})
    repos = {}
    for c in commits:
        r = repos.setdefault(c["repo"], {"repo": c["repo"], "first": c["t"], "last": c["t"], "commits": 0, "messages": []})
        r["last"] = c["t"]; r["commits"] += 1
        if c["msg"] not in r["messages"] and len(r["messages"]) < 8:
            r["messages"].append(c["msg"][:120])
    rl = []
    for r in sorted(repos.values(), key=lambda r: -r["commits"]):
        rl.append({"repo": r["repo"], "first": r["first"].strftime("%H:%M"), "last": r["last"].strftime("%H:%M"),
                   "commits": r["commits"], "messages": r["messages"]})
    return {"commitCount": len(commits), "estimatedMinutes": total, "sessions": sessions, "repos": rl}


def load():
    if os.path.exists(OUT):
        return json.load(open(OUT, encoding="utf-8"))
    return {"description": "", "updatedAt": None, "days": {}}


def hm(t):
    """'HH:MM'(24:00可)を分に。読めなければNone"""
    try:
        h, m = str(t).split(":")
        v = int(h) * 60 + int(m)
        return v if 0 <= v <= 1440 else None
    except Exception:
        return None


def extract_tasks(path):
    """tasks.json(progress-tracker-dashboard)から、checkHistoryにstart/endがある件を日付ごとに抜き出す(2027-01-01追加)"""
    t = json.load(open(path, encoding="utf-8"))
    by_day = {}

    def walk(ts):
        for x in ts or []:
            yield x
            yield from walk(x.get("subtasks"))
    for x in walk(t.get("tasks")):
        for c in x.get("checkHistory") or []:
            if not isinstance(c, dict):
                continue
            a, b = hm(c.get("start")), hm(c.get("end"))
            if a is None or b is None or b < a or not c.get("date"):
                continue
            # 実際に対応していた時間帯(spans、30分以上空いた時間は除外。2027-01-02追加)。無ければstart〜end
            spans = []
            for sp in c.get("spans") or []:
                sa, sb = hm((sp or {}).get("start")), hm((sp or {}).get("end"))
                if sa is not None and sb is not None and sb >= sa:
                    spans.append({"start": sp["start"], "end": sp["end"]})
            mins = sum(hm(sp["end"]) - hm(sp["start"]) for sp in spans) if spans else b - a
            by_day.setdefault(c["date"], []).append({
                "id": x.get("id"), "title": x.get("title") or x.get("task") or "",
                "start": c["start"], "end": c["end"], "spans": spans, "minutes": mins,
                "room": c.get("room", ""), "timeSource": c.get("timeSource", ""),
                "summary": (c.get("summary") or "")[:200]})
    out = {}
    for d, items in by_day.items():
        items.sort(key=lambda i: (hm(i["start"]), i["id"] or ""))
        # 時間帯が重なる部分を二重に数えない合計
        total, cur = 0, None
        ranges = []
        for i in items:
            ranges += [(hm(sp["start"]), hm(sp["end"])) for sp in i["spans"]] or [(hm(i["start"]), hm(i["end"]))]
        for a, b in sorted(ranges):
            if cur and a <= cur[1]:
                cur[1] = max(cur[1], b)
            else:
                if cur:
                    total += cur[1] - cur[0]
                cur = [a, b]
        if cur:
            total += cur[1] - cur[0]
        out[d] = {"tasks": items, "recordedMinutes": total}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date"); ap.add_argument("--from", dest="frm"); ap.add_argument("--to")
    ap.add_argument("--rooms")
    ap.add_argument("--tasks", help="progress-tracker-dashboardのdata/tasks.jsonのパス(各タスクの開始・終了時刻を抜き出す)")
    a = ap.parse_args()
    if a.date:
        days = [dt.date.fromisoformat(a.date)]
    elif a.frm and a.to:
        d0, d1 = dt.date.fromisoformat(a.frm), dt.date.fromisoformat(a.to)
        days = [d0 + dt.timedelta(n) for n in range((d1 - d0).days + 1)]
    elif a.tasks:
        days = []
    else:
        ap.error("--date か --from/--to か --tasks を指定")
    rooms = json.load(open(a.rooms, encoding="utf-8")) if a.rooms else None
    data = load()
    data["description"] = ("Claudeでの開発時間の目安(2026-12-31新設)。scripts/dev_log.pyがGitHubの保存記録(コミット)から計算し、"
                           "毎晩0時のマネージャールーム日次ログが前日分を追記する。保存と保存の間が%d分未満なら続けて作業していたとみなし、"
                           "かたまりごとに%d分を足す。サイトの画面からの保存・bot・毎晩の記録コミットは除く。roomsはその日に更新があったルーム"
                           "(list_sessionsのルーム名・一行要約・最終更新時刻。最終更新時刻は終了時刻の目安)。保存しなかった作業は入らないため、あくまで目安。"
                           "tasks/recordedMinutesは、progress-tracker-dashboardのtasks.jsonの各タスクのcheckHistoryに書かれた実際の開始・終了時刻(各ルームの今夜の記録、2027-01-01〜)を抜き出したもの(各タスクのspans=30分以上空いた時間を除いた時間帯があればそれを使い、recordedMinutesは重なりを二重に数えない合計)。"
                           % (GAP_MIN, PAD_MIN))
    for d in days:
        key = d.isoformat()
        s = summarize(day_commits(d))
        old = data["days"].get(key, {})
        s["rooms"] = rooms if rooms is not None else old.get("rooms", [])
        s["method"] = "commits-gap%d-pad%d" % (GAP_MIN, PAD_MIN)
        data["days"][key] = s
        print(key, s["commitCount"], "commits", s["estimatedMinutes"], "min", len(s["rooms"]), "rooms")
    if a.tasks:
        rec = extract_tasks(a.tasks)
        for key in list(data["days"].keys()):
            data["days"][key].pop("tasks", None); data["days"][key].pop("recordedMinutes", None)
        for key, v in rec.items():
            data["days"].setdefault(key, {"commitCount": 0, "estimatedMinutes": 0, "sessions": [], "repos": [], "rooms": []}).update(v)
        print("tasks.jsonの開始・終了時刻:", len(rec), "日分")
    data["days"] = dict(sorted(data["days"].items()))
    data["updatedAt"] = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S+00:00")
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2); f.write("\n")


if __name__ == "__main__":
    main()
