// routine.js — ルーティン(毎日やること)の共通部品(2026-12-30)
//
// ユーザー依頼: タスク入力もジャーナル入力と同じく、デフォルトの項目をチェックするだけに/毎日自動で出す/
// 「ルーティン」としてまとめる/週・月で集計してグラフ化/タスク入力でチェックしたらジャーナル側にも自動で入る(両方向)。
// ・一覧: data/profile.json の routineItems(どのページの「設定」からでも同じ一覧を編集)
// ・毎日の○×: data/routine-log.json の days[日付][名前](タスク入力・ジャーナル入力・集計が同じ記録を使う)
// GASのURLと合言葉は、タスク入力ページの「接続の設定」で端末に記憶したものを使う。

const Routine = {
  KEY_URL: "miraiJournal.gasUrl",
  KEY_PASS: "miraiJournal.passphrase",
  RAW: "https://raw.githubusercontent.com/gurii-gabreh/mirai-journal/main/data/",
  items: [],
  days: {},
  _editing: [],
  _onSaved: null,

  store(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
  url() { return this.store(this.KEY_URL); },
  pass() { return this.store(this.KEY_PASS); },
  esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); },

  // 一覧と記録を読む。GASのURLがあればGAS(最新)、無ければGitHubの公開ファイル(数分遅れることがある)
  async load() {
    if (this.url()) {
      const j = await (await fetch(this.url() + "?action=routine", { cache: "no-store" })).json();
      if (!j.ok) throw new Error(j.message || j.error);
      this.items = j.items || [];
      this.days = j.days || {};
    } else {
      const [p, l] = await Promise.all([
        fetch(this.RAW + "profile.json", { cache: "no-store" }).then((r) => r.json()),
        fetch(this.RAW + "routine-log.json", { cache: "no-store" }).then((r) => r.json()),
      ]);
      this.items = p.routineItems || [];
      this.days = l.days || {};
    }
    return this;
  },

  dayOf(date) { return this.days[date] || {}; },

  async post(body) {
    if (!this.url() || !this.pass()) throw new Error("保存するには、タスク入力ページの「接続の設定」でGASのURLと合言葉を記憶してください。");
    const j = await (await fetch(this.url(), { method: "POST", body: JSON.stringify(Object.assign({ passphrase: this.pass() }, body)) })).json();
    if (!j.ok) throw new Error(j.error === "unauthorized" ? "合言葉が違います。" : (j.message || j.error));
    return j;
  },

  // 1項目の○×を記録(タスク入力のチェック)
  async setCheck(date, name, done) {
    const j = await this.post({ action: "setRoutine", date, name, done });
    this.days[date] = j.day || Object.assign({}, this.dayOf(date), { [name]: done });
    return j;
  },

  // ---- 設定(モーダル): ルーティンの追加・削除 ----
  initModal(onSaved, showMsg) {
    this._onSaved = onSaved;
    const box = document.createElement("div");
    box.innerHTML = `
  <div class="modal-back" id="routineModal" hidden>
    <div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="routineTitle">
      <h2 id="routineTitle" style="font-size:15px;margin-bottom:10px;">ルーティン</h2>
      <p class="form-hint" style="margin-bottom:10px;">タスク入力とジャーナル入力に、毎日チェック欄として表示する項目です。どちらのページで付けたチェックも同じ記録になり、「ルーティン集計」で週・月ごとに集計します。</p>
      <ul id="routineList" class="routine-list"></ul>
      <div class="rt-add-row">
        <input class="form-input" type="text" id="newRoutine" maxlength="40" placeholder="例: 読書" />
        <button type="button" class="btn-secondary" id="addRoutine">追加</button>
      </div>
      <div class="rt-actions">
        <button type="button" class="btn-secondary" id="closeRoutine">閉じる</button>
        <button type="button" class="btn-primary" id="saveRoutine">保存</button>
      </div>
    </div>
  </div>`;
    document.body.appendChild(box.firstElementChild);
    const modal = document.getElementById("routineModal");
    const render = () => {
      document.getElementById("routineList").innerHTML = this._editing.length
        ? this._editing.map((n, i) => `<li><span>${this.esc(n)}</span><button type="button" class="btn-secondary btn-icon rm-del" data-i="${i}" aria-label="${this.esc(n)}を消す">✕</button></li>`).join("")
        : `<li><span class="form-hint">まだありません</span></li>`;
    };
    document.getElementById("settingsBtn").addEventListener("click", () => { this._editing = this.items.slice(); render(); modal.hidden = false; });
    document.getElementById("closeRoutine").addEventListener("click", () => { modal.hidden = true; });
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.hidden = true; });
    const add = () => {
      const inp = document.getElementById("newRoutine"); const v = inp.value.trim();
      if (v && !this._editing.includes(v)) this._editing.push(v);
      inp.value = ""; render();
    };
    document.getElementById("addRoutine").addEventListener("click", add);
    document.getElementById("newRoutine").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    document.getElementById("routineList").addEventListener("click", (e) => {
      const b = e.target.closest(".rm-del"); if (!b) return;
      this._editing.splice(Number(b.dataset.i), 1); render();
    });
    document.getElementById("saveRoutine").addEventListener("click", async () => {
      const btn = document.getElementById("saveRoutine"); btn.disabled = true;
      try {
        const j = await this.post({ action: "saveRoutine", items: this._editing });
        this.items = j.items || this._editing.slice();
        modal.hidden = true;
        if (showMsg) showMsg("ルーティンを保存しました", "success");
        if (this._onSaved) this._onSaved();
      } catch (err) {
        modal.hidden = true;
        if (showMsg) showMsg("保存できませんでした: " + err.message, "error");
      } finally { btn.disabled = false; }
    });
  },
};
