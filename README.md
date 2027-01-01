# Mirai Journal(未来ジャーナル)

AIと音声で面談しながら1日を振り返り、目標への進捗・強み・キャリア候補・社会トレンドを蓄積していく個人用ジャーナルアプリ。

## 2026-10-04 全面改修: localStorage + API直呼び出し → JSON正本 + ビューアー

元々はブラウザのlocalStorageにデータを保存し、Gemini API/OpenRouter APIをブラウザから直接呼び出す構成だった。
この構成には以下の問題があった。

- APIキーをブラウザに保存・送信する必要があり、ユーザーが毎回APIキーを管理する手間があった
- データがブラウザのlocalStorageにしかなく、端末をまたいだ閲覧・バックアップができなかった
- Gemini/OpenRouterのAPI課金が発生しうる構成だった

これを、progress-tracker-dashboard管理下の他アプリ(claude-voice-bridge等)と同じ「JSON正本 + GitHub管理 + ビューアー」方式に合わせて全面改修した(経緯は`gurii-gabreh/progress-tracker-dashboard`の`data/tasks.json` MJ-001、`data/manager-room-log.json`の2026-10-04分を参照)。

### 記録フロー(2経路、2026-10-19に②を追加)

**①Gemini Live音声面談**
1. Geminiアプリの「Gemini Live」機能(Gem)で、1日の振り返り面談を行う
2. 面談終了時に自動保存されたトランスクリプトをコピーし、`claude-voice-bridge`サイドパネルの「📓 ジャーナル面談」タブへ貼り付けて保存する(生トランスクリプトは`claude-voice-bridge`側の`data/journal.json`へ保存される)
3. 同じ内容をClaude Codeのチャットへ貼り付けて分析を依頼する

**②日報(テキスト、手書き問わず)**
1. その日の日報をClaude Codeのチャットへ直接貼り付けて記録を依頼する(claude-voice-bridgeは経由しない)

**③ChatGPTでの面談、または手入力(2026-12-09追加、progress-tracker-dashboardのMJ-004)**
1. ChatGPTで面談する場合: ChatGPTのProjectに`docs/chatgpt-project-journal.md`の指示文を設定して面談し、最後に「記録用まとめを出して」と送る
2. 手入力の場合: `docs/manual-entry-template.md`のひな形(日付・本文・習慣の○×・関連する目標の4項目)を埋める
3. 出てきた【ジャーナル記録】〜【ここまで】を、Claude Codeの「ジャーナル専用ルーム」(このリポジトリのルーム)に貼る。貼った時点で、その場で記録・分析・push まで行う

各エントリの`source`に記録元(`gemini`/`chatgpt`/`manual`)を残す。

いずれの経路でも、以降は共通:
1. Claudeが`codex exec`で分析をCodexへ委任し、結果をレビューする
2. Claudeが`data/journals.json`・`data/profile.json`へ直接commit・pushする(同じ日に①②両方あれば同一エントリに統合)

詳しくはアプリ内の「このアプリについて」ページ(`pages/settings.html`)を参照。

### データ構成

- **`data/journals.json`**: 日々のジャーナル本文(`rawTranscript`または`dailyReport`)+AI分析結果。高頻度で追記される。各エントリには`habits`(その日本文中で言及された習慣項目の実施有無を○×で記録する配列、固定マスタ無し、2026-10-19追加)も含む。
- **`data/dev-log.json`**: Claudeでの開発時間の目安(2026-12-31追加、ユーザー依頼「どれだけ作業して自己研鑽したかを明確にしたい」)。`scripts/dev_log.py`がGitHubの保存記録(コミット)から日ごとに計算する(保存と保存の間が30分未満なら続けて作業とみなし(2027-01-02に60分から変更)、かたまりごとに15分を足す。サイトの画面からの保存・bot・毎晩の記録コミットは除く)。毎晩0時のマネージャールーム日次ログが前日分と「その日に更新があったルーム」(ルーム名・一行要約・最終更新時刻)を追記する。2026-10-04〜12-30は保存記録から埋め戻し済み(ルームの情報は無し)。ジャーナル一覧の「選んだ日の記録」とルーティン集計に表示する。2027-01-01からは、GitHub Actions(`.github/workflows/dev-log.yml`、毎日0:37 JST、無料)が直近3日分を計算し直し、あわせてprogress-tracker-dashboardの`tasks.json`から各タスクの実際の開始・終了時刻(各ルームの今夜の記録が`checkHistory`に書く`start`/`end`と、30分以上空いた時間を除いた時間帯`spans`)を抜き出して各日の`tasks`・`recordedMinutes`(重なる時間は1回だけ数えた合計)に入れる。画面は記録がある日は「記録」、無い日は保存記録からの「目安」を表示する(画面が読むのは小さいdev-log.jsonだけ)。
- **`data/tomorrow-tasks.json`**: 「明日やること」の一覧(やること・時間・状態・カレンダー予定ID)。画面からGAS経由で、ジャーナル専用ルームからClaudeが書き込む(2026-12-27追加、MJ-005。詳細は`docs/tomorrow-tasks-setup.md`)。
- **`data/profile.json`**: 目標・強み・キャリア候補・トレンド・週次レポート・自己分析などの集計データ。低頻度で、分析のたびにまとめて更新される。

この2分割は、更新頻度・GAS書き込み方式との相性・破損時の被害範囲・git差分の見やすさを基準にした設計原則に基づく(詳細: `progress-tracker-dashboard`の`data/claude-core-rules.md`ルール29、`data/ai-config.json`の`management.jsonSplittingPrinciple`)。

### 書き込みの方針

このリポジトリへの書き込み(`data/journals.json`・`data/profile.json`の更新)は、**常にClaude Codeセッションが直接commitする**。サイト側(index.html・pages/*.html)にはデータの保存・編集・削除機能を一切持たせず、JSONを読んで表示するだけのビューアーとした。新規GASデプロイ・APIキー設定は不要。

**例外(2026-12-27、MJ-005、ユーザー承認)**: 「タスク入力」ページ(`pages/tasks.html`、2026-12-29に「明日やること」から名前変更)だけは、画面から追加・完了を保存できる。保存はGAS(`gas/Code.gs`)が`data/tomorrow-tasks.json`への書き込みとGoogleカレンダーへの予定登録を行う。合言葉とGitHubトークンはGASのスクリプトプロパティにだけ置き、このリポジトリには置かない。2026-12-29からは「ジャーナル入力」ページ(`pages/journal-input.html`、ユーザー依頼「ジャーナルは手で入力もできるようにしたい」)でも、手入力ひな形と同じ項目(日付・本文・今日やったこと=習慣の○×・関連する目標)をGAS経由で`journals.json`に保存できる(同じ日の記録があれば日報欄に追記、記録元は手入力)。分析はジャーナル専用ルームで後から行う。ヘッダーの「設定」で、「今日やったこと」に最初から出す「ルーティン」(`profile.json`の`routineItems`)を追加・削除できる。

**ルーティン(2026-12-30追加)**: タスク入力の入力画面にも、ルーティンが毎日チェック欄で自動表示される。タスク入力・ジャーナル入力のどちらで付けたチェックも`data/routine-log.json`(日付ごとの○×)の1か所に記録され、両方の画面に反映される(両方向で連動)。「ルーティン集計」ページ(`pages/routine-stats.html`)で週(月曜はじまり)・月ごとの達成率と日ごとの達成数をグラフで見られる。ルーティンはGoogleカレンダーには登録しない(ユーザー選択)。その他の項目(分析結果・目標など)は引き続きClaude Codeセッションだけが書き込む。

### 旧構成からの変更点

- 削除: `js/storage.js`(localStorage)、`js/gemini.js`(Gemini API直接呼び出し)、`js/openrouter.js`(OpenRouter API直接呼び出し)、`js/sheets.js`(Googleスプレッドシート連携)、`js/journal.js`(旧パイプライン)
- 新設: `js/data.js`(JSON正本からの読み取り専用フェッチモジュール)
- `pages/settings.html`: API設定ページから「このアプリについて」(新しい記録フローの説明)ページへ作り替え
- 各ページから保存・分析実行・追加編集削除のボタン/モーダルを撤去し、閲覧専用に変更
