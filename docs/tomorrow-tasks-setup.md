# 「明日やること」の準備と使い方(MJ-005)

- 作成: 2026-12-27(progress-tracker-dashboardのMJ-005、ユーザー承認「この計画で実装開始、✅は保存と同時、合言葉は端末記憶でOK」)。
- 画面: `pages/tasks.html`(メニューの「タスク入力」。2026-12-29に「明日やること」から名前変更し、最初に月カレンダーを表示→日付を押すとその日の入力画面、に変更)。データ: `data/tomorrow-tasks.json`(日記の`journals.json`とは別ファイル)。
- GAS: `gas/Code.gs`・`gas/appsscript.json`。合言葉・GitHubトークンはこのリポジトリには置かない(GASのスクリプトプロパティにだけ置く)。

## 動き

| 操作 | 表(JSON) | Googleカレンダー |
|---|---|---|
| 画面で保存(やることは必須、時間は空でも可=2026-12-29変更) | 追加 | その場で予定を作る(時間あり=1時間、時間なし=終日) |
| ジャーナル入力の「明日やること」 | 日付の翌日のタスクとして追加(source=journal) | その場で予定を作る(同上) |
| 画面でチェック | 完了/未完了 | その場で予定名を「✅予定名→完了」にする/元の名前に戻す(2026-12-29 ユーザー指定) |
| ルームで「【明日やること】〇〇 15時」 | Claudeが追加(source=room) | Claudeが追加の直後にGASの「同期」を呼び、その場で登録(2026-12-29 ユーザー指示「アプリに反映とスケジュールに反映までして」) |
| ルームで「〇〇終わった」 | Claudeが完了にする | 同じく「同期」で「✅予定名→完了」に |
| 画面で「編集」(やること・日付・時間) | 変更(日付を変えるとその日の表に移る) | 予定の名前・日時も合わせて変更(完了済みは「✅〇〇→完了」の形を保つ) |

- 別の端末やルームで先に更新されていたら、上書きせずに最新の内容を表示し直す(GitHubの版=shaで確認)。
- Googleカレンダーの予定には完了の印が無いため、完了は表で管理し、カレンダーは予定名「✅予定名→完了」で表す。
- 「カレンダーに更新」(GASの同期 action=syncCalendar)だけは合言葉なしで受け付ける(2026-12-29 ユーザー承認)。GitHubのJSONの内容どおりにカレンダーを合わせるだけで、JSONの中身は変えられないため。ルームには合言葉を渡せない(GASはリクエストのヘッダーを読めない。公式のWeb appsのイベント引数一覧にヘッダーが無い)ための措置。
- 「カレンダーに更新」で反映するものが0件のときは、GitHubに書き込まない(空の記録を増やさないため、2026-12-29)。

## 最初の準備(ユーザー作業、1回だけ)

### 1. GitHubのトークンを作る(無料)
GitHub公式の手順(Managing your personal access tokens)より:
1. GitHub右上のプロフィール画像 → Settings → 左の Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
2. Token name(例: mirai-journal-tasks)、Expiration(期限)を選ぶ
3. Repository access は「Only select repositories」で **mirai-journal だけ** を選ぶ
4. Permissions の Repository permissions で **Contents を Read and write** にする(公式: このAPIには「Contents」の書き込み権限が必要)
5. Generate token → 表示されたトークンをコピー(チャットには貼らない)

### 2. GASを作る
1. https://script.google.com で「新しいプロジェクト」を作る(名前例: Mirai Journal 明日やること)
2. 左の歯車「プロジェクトの設定」→「「appsscript.json」マニフェスト ファイルをエディタで表示する」にチェック
3. エディタで `Code.gs` を、このリポジトリの `gas/Code.gs` の中身に丸ごと置き換える
4. `appsscript.json` を、このリポジトリの `gas/appsscript.json` の中身に丸ごと置き換える(タイムゾーン Asia/Tokyo などが入っている)
5. 保存する

### 3. 合言葉とトークンを入れる(スクリプトプロパティ)
Apps Script公式の手順(Properties Service)より: 左の「プロジェクトの設定」→ スクリプト プロパティ →「スクリプト プロパティを追加」で、次の2つを入れて保存する。

| プロパティ | 値 |
|---|---|
| `PASSPHRASE` | 自分で決めた合言葉 |
| `GITHUB_TOKEN` | 1.でコピーしたトークン |

### 4. 許可と公開
1. エディタで関数 `authorizeOnce` を選んで「実行」→ Googleアカウントの許可画面で、カレンダーと外部サービスへの接続を許可する
2. 右上「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」、次のユーザーとして実行「自分」、アクセスできるユーザー「全員」→ デプロイ
3. 表示された「ウェブアプリのURL」(`/exec` で終わる)をコピー

### 5. 画面で接続する(端末ごとに1回)
`pages/tasks.html`(タスク入力)のカレンダー画面の下にある「接続の設定」に、GASのURLと合言葉を入れて「この端末に記憶」。PC・iPhoneそれぞれで1回ずつ行う。

- `Code.gs` を直したときは、GASに貼り直して「デプロイを管理」→ 編集 → バージョン「新バージョン」で更新する。

## ジャーナル専用ルームからの記録(Claudeの手順)
- 「【明日やること】〇〇 15時」(日付が無ければ明日=日本時間)→ `data/tomorrow-tasks.json` の`tasks`に`taskSchema`どおり1件追加(`id`は`t_room_<unixミリ秒>`、`source`="room"、`calendarEventId`=null、`calendarDoneMarked`=false)。時間が無いときは終日のタスクにする(2026-12-29から時間は任意)。
- 「〇〇終わった」→ 該当の`status`を"完了"、`completedAt`を記録。該当が複数・無いときは聞く。
- JSONをPythonで確認してからmainへcommit・push。
- pushの直後に、GASの同期を呼んでカレンダーへ反映する(合言葉不要。GASのURLは公開してよい値):
  `curl -sL --data '{"action":"syncCalendar"}' <GASのURL>` → `"ok":true` を確かめ、返答で「アプリとカレンダーに反映しました」と伝える。
  (`-X POST` は付けない。付けると転送先でもPOSTのままになり、応答が読めない。2026-12-30に確認)
- GASのURL: https://script.google.com/macros/s/AKfycbwqkzLRNtuMERN1X-Hc0337Iyz5Jbxi64M_SCmnM7vaQaBibeHZyTHiL_3xkd4AQWU/exec(2026-12-29デプロイ)

## 削除の扱い(2026-12-30 ユーザー指定、同日に「作り直す」から変更)
- 実際の確認で、Googleカレンダー側で削除した予定も、GASの `CalendarApp.getEventById` では取れてしまうことが分かった。そのため、その日の前後の予定一覧(`Calendar.getEvents`)に入っているかで「本当にあるか」を確かめる(`getLiveEvent_`)。
- **カレンダー側で削除** → タスク入力を開いたとき(一覧の読み込み)と「カレンダーに更新」のときに見つけ、タスクを「削除」にする(作り直さない)。編集・完了の操作時に見つけた場合も「削除」にする。
- **アプリで削除**(各行の「削除」→確認)→ タスクを「削除」にし、Googleカレンダーの予定も消す(JSONの書き込みが成功してから消す)。
- 「削除」のタスクはデータに残る。日ごとの表・カレンダーの色付け・「完了以外」からは外れ、一覧の「削除」に出る。「元に戻す」で削除前の状態に戻し、予定を作り直す。
- **ルームで削除**(「〇〇削除して」)→ Claudeがstatusを"削除"(deletedBy="room")にしてpushし、同期を呼ぶ。同期は「削除」のタスクの予定が残っていれば消す。

## 確認用の機能と自動テスト(2026-12-30)
- 確認: `<GASのURL>?action=calendarCheck`(合言葉不要・読み取りのみ)。既定カレンダー(メールは一部伏せる)と、各タスクの予定が本当にあるか(`found`)・予定名・日時を返す。
- 本物のカレンダーでの自動テスト: `curl -sL --data '{"action":"selfTest","testKey":"<TEST_KEY>"}' <GASのURL>`。7日後の23:00に「【テスト】Mirai Journal 自動テスト」を作り、時間変更・終日・✅・削除の見分けを確かめて、最後に必ず消す。GitHubのデータは触らない。
- `TEST_KEY` はGASのスクリプトプロパティに置く(テストしか実行できない鍵。合言葉とは別)。
