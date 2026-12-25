// HARBOUR GP — オンライン対戦の操作パネル（身内むけの試験版）
//
// 画面の作りには手を入れず、**自分で小さなパネルを足すだけ**にしてある。
// index.html への追記はこのファイルを読み込む1行だけ。
// **既定では出さない**。`?mp=1` を付けたときだけ出る。
// オンライン対戦はまだ試験中（4人での実機確認が済んでいない）ため、
// 普通に遊ぶ人には見えないようにしている。

import { MP, standings, raceComplete, SEND_HZ } from "./mp.js";

const Q = new URLSearchParams(location.search);
if (Q.get("mp") !== "1") { /* 何もしない */ } else {

// 既定のサーバー。`?server=...` を付けた場合はそれが最優先（従来どおり）。
// 付けない場合は、手元での開発（127.0.0.1 / localhost / file 直開き）のときだけ
// ローカルのサーバーを見に行き、それ以外（GitHub Pages で公開した本番）では
// 本番の部屋サーバーを使う。こうしないと、公開したページが手元の 18788 番を
// 探しにいってしまい、配った人は誰もつながらない。
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]", ""];
const PROD_BASE = "https://harbour-gp-server.ytrstr1007.workers.dev";
const DEFAULT_BASE = Q.get("server")
  || (LOCAL_HOSTS.includes(location.hostname) ? "http://127.0.0.1:18788" : PROD_BASE);
const mp = new MP({ base: DEFAULT_BASE });
window.__mp = mp;
window.__mpMod = { standings, raceComplete, SEND_HZ };   // 試験用: 順位の計算と送信の速さを外から見る

// ---------------- パネル ----------------
const el = document.createElement("div");
el.id = "mpPanel";
el.innerHTML = `
<style>
  #mpPanel { position: fixed; right: 10px; top: 10px; z-index: 99999; width: 268px;
             font: 12px/1.55 system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif;
             background: rgba(14,19,26,.93); color: #e7edf3; border: 1px solid #38455a;
             border-radius: 10px; padding: 10px; backdrop-filter: blur(4px); }
  #mpPanel.min { width: auto; padding: 6px 10px; }
  #mpPanel.min > *:not(.hd) { display: none; }
  #mpPanel .hd { display: flex; justify-content: space-between; align-items: center;
                 font-weight: 700; margin-bottom: 6px; cursor: pointer; }
  #mpPanel .warn { background: #3a2a12; border: 1px solid #7a5a20; border-radius: 6px;
                   padding: 5px 7px; font-size: 11px; margin-bottom: 7px; }
  #mpPanel input, #mpPanel button { font: inherit; border-radius: 6px; border: 1px solid #3d4b5e;
                   background: #1a212c; color: inherit; padding: 4px 7px; }
  #mpPanel button { cursor: pointer; }
  #mpPanel button:hover:not(:disabled) { background: #26303f; }
  #mpPanel button:disabled { opacity: .4; cursor: default; }
  #mpPanel .r { display: flex; gap: 5px; margin: 5px 0; align-items: center; }
  #mpPanel .r > input { flex: 1; min-width: 0; }
  #mpPanel .code { font-size: 17px; font-weight: 700; letter-spacing: .1em; }
  #mpPanel .seats { display: flex; gap: 4px; margin: 6px 0; }
  #mpPanel .st { flex: 1; text-align: center; border: 1px solid #38455a; border-radius: 5px;
                 padding: 3px 0; font-size: 11px; background: #161d27; }
  #mpPanel .st.on { border-color: #4a8; background: #13251f; }
  #mpPanel .st.me { border-color: #6ad; background: #13202c; }
  #mpPanel #mpLog { max-height: 108px; overflow: auto; font-size: 11px;
                    background: #0c1117; border: 1px solid #26303f; border-radius: 5px;
                    padding: 4px 6px; margin-top: 6px; }
  #mpPanel .ok { color: #7ddba0 } #mpPanel .bad { color: #f09a9a } #mpPanel .dim { opacity: .62 }
  #mpPanel table { width: 100%; border-collapse: collapse; margin: 6px 0; font-size: 11px; }
  #mpPanel th, #mpPanel td { text-align: left; padding: 2px 4px; border-bottom: 1px solid #263040; }
  #mpPanel th { opacity: .6; font-weight: 600; }
  #mpPanel tr.mine td { background: #13202c; }
  #mpPanel tr.fin td { color: #7ddba0; }
  #mpPanel tr.stale td { opacity: .45; }
  #mpPanel #mpResult:not(:empty) { border: 1px solid #4a8; background: #13251f; border-radius: 6px;
                                   padding: 6px 8px; margin: 6px 0; font-size: 11px; }
</style>
<div class="hd"><span>オンライン対戦（試験）</span><span id="mpFold" class="dim">▾</span></div>
<div class="warn"><b>身内むけの試験版です。</b>相手の車は見た目だけ合わせています（当たり判定は自分の車だけ正しい）。</div>
<div class="r"><input id="mpBase" value="${DEFAULT_BASE}" spellcheck="false"></div>
<div class="r"><button id="mpMake">部屋を作る</button></div>
<div class="r"><input id="mpCode" placeholder="コード" spellcheck="false" autocapitalize="characters"><button id="mpJoin">入る</button></div>
<div class="r">コード <span id="mpShow" class="code dim">—</span></div>
<div class="seats" id="mpSeats"></div>
<div class="r"><label>周回 <input id="mpLaps" type="number" min="1" max="20" value="3" style="width:52px"></label><button id="mpStart" disabled>みんなでスタート</button></div>
<div class="r"><button id="mpExt" disabled>/extend</button><button id="mpState" disabled style="display:none"></button></div>
<table id="mpStand"></table>
<div id="mpDiag" class="r"></div>
<div id="mpResult"></div>
<div id="mpLog"></div>
`;
document.body.appendChild(el);

const $$ = (id) => document.getElementById(id);
const logEl = $$("mpLog");
function say(text, kind = "") {
  const t = new Date().toLocaleTimeString("ja-JP");
  logEl.insertAdjacentHTML("afterbegin", `<div class="${kind}">[${t}] ${text}</div>`);
  while (logEl.children.length > 40) logEl.lastElementChild.remove();
}
mp.onEvent = (e) => {
  if (e.text) say(e.text, e.kind);
  if (e.kind === "seat") { $$("mpStart").disabled = false; $$("mpExt").disabled = false; $$("mpState").disabled = false; }
  if (e.kind === "roster") drawSeats(e.players, e.mySlot);
  if (e.kind === "closed") { $$("mpStart").disabled = true; $$("mpExt").disabled = true; drawSeats([], null); }
  if (e.kind === "start") {
    if (e.laps) { mp.laps = e.laps; $$("mpLaps").value = String(e.laps); }
    say(`席 ${e.from} が開始の合図（${e.laps || mp.laps}周 / ${e.delayMs}ms 後）`, "ok");
    setTimeout(beginRace, Math.max(0, e.delayMs));
  }
};

function drawSeats(players, mySlot) {
  const map = new Map((players || []).map((p) => [p.slot, p]));
  $$("mpSeats").innerHTML = Array.from({ length: 4 }, (_, i) => {
    const p = map.get(i);
    const cls = p && p.connected ? (i === mySlot ? "st on me" : "st on") : "st";
    return `<div class="${cls}">席${i}${i === mySlot ? "<br>自分" : p && p.connected ? "<br>参加" : "<br>空き"}</div>`;
  }).join("");
}
drawSeats([], null);

$$("mpFold").parentElement.onclick = () => el.classList.toggle("min");

$$("mpMake").onclick = async () => {
  mp.base = $$("mpBase").value.replace(/\/+$/, "");
  try {
    const j = await mp.create();
    $$("mpShow").textContent = j.display; $$("mpShow").className = "code ok";
    $$("mpCode").value = j.display;
    mp.connect(j.code);
  } catch (e) { say(`部屋を作れません: ${e.message}`, "bad"); }
};

$$("mpJoin").onclick = () => {
  mp.base = $$("mpBase").value.replace(/\/+$/, "");
  const c = $$("mpCode").value.replace(/-/g, "").toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(c)) { say("コードは10文字です（ハイフンは無くてもよい）", "bad"); return; }
  $$("mpShow").textContent = $$("mpCode").value; $$("mpShow").className = "code ok";
  mp.connect(c);
};

$$("mpState").onclick = async () => {
  try { const r = await mp.state(); say(`/state → ${r.status} ${JSON.stringify(r.body)}`); }
  catch (e) { say(`/state の失敗: ${e.message}`, "bad"); }
};

$$("mpExt").onclick = async () => {
  try { const r = await mp.extend(2); say(`/extend seq=2 → ${r.status} ${JSON.stringify(r.body)}`, r.status === 200 ? "ok" : "bad"); }
  catch (e) { say(`/extend の失敗: ${e.message}`, "bad"); }
};

$$("mpStart").onclick = () => {
  const delay = 1500;
  const laps = Math.max(1, Math.min(20, parseInt($$("mpLaps").value, 10) || 3));
  if (!mp.sendStart(delay, laps)) { say("つながっていません", "bad"); return; }
  say(`開始の合図を出しました（${laps}周 / ${delay}ms 後）`, "ok");
  setTimeout(beginRace, delay);
};

// ゲームのタイトル画面の「フリー走行」を押すのと同じことをする。
// **game.js の進行は変えない。**
function beginRace() {
  const g = window.__game;
  if (g && g.state && g.state() !== "title") { say("すでにレース中です", "dim"); return; }
  const b = document.getElementById("startBtn");
  if (!b || b.disabled) { say("まだ読み込み中です", "bad"); return; }

  // **前のレースの控えと画面を作り直す**（F-9）。
  // これをしないと、2回目のレースで前のゴールと前の結果が残る。
  mp.resetRace();
  resultShown = false;
  lastStandKey = "";
  $$("mpResult").innerHTML = "";
  $$("mpStand").innerHTML = "";

  b.click();
  // **フリー走行（999周）ではなく周回数の決まったレースにする。**
  // setupRace() の直後に呼ぶので、事故と障害物の仕込みは走らないままになる
  const laps = mp.laps || 3;
  if (typeof window.__mpRace === "function") {
    const r = window.__mpRace(laps);
    say(`${r.LAPS} 周のレースにしました`, "ok");
  } else {
    say("このゲームの版は周回数の設定に対応していません（フリー走行で走ります）", "bad");
  }
  el.classList.add("min");
  raceOnScreen = true;
}

// ---------------- 順位表と結果（Phase 8） ----------------
let raceOnScreen = false, resultShown = false, lastStandKey = "", lastDiag = "";

function fmtT(t) {
  if (!t || !Number.isFinite(t) || t <= 0) return "—";
  const m = Math.floor(t / 60), s = t - m * 60;
  return m > 0 ? `${m}:${s.toFixed(3).padStart(6, "0")}` : s.toFixed(3);
}

function drawStandings() {
  const g = window.__game;
  if (!g || mp.mySlot === null) { $$("mpStand").innerHTML = ""; return; }
  const rows = standings(mp, g);
  if (!rows.length) { $$("mpStand").innerHTML = ""; return; }

  // 中身が変わっていなければ描き直さない（重い端末での無駄を避ける）
  const key = rows.map((r) => `${r.pos}:${r.slot}:${r.lap}:${r.finished ? 1 : 0}:${Math.floor(r.dist)}`).join("|");
  if (key !== lastStandKey) {
    lastStandKey = key;
    $$("mpStand").innerHTML =
      `<tr><th>順</th><th>席</th><th>周</th><th>状態</th><th>ラップ</th></tr>` +
      rows.map((r) => {
        const cls = [r.me ? "mine" : "", r.finished ? "fin" : "", r.stale ? "stale" : ""].filter(Boolean).join(" ");
        const st = r.dnf ? "リタイア" : r.finished ? "ゴール" : r.stale ? "通信なし" : "走行中";
        return `<tr class="${cls}"><td>${r.pos}</td><td>${r.slot}${r.me ? "（自分）" : ""}</td>` +
               `<td>${r.lap}/${mp.laps}</td><td>${st}</td><td>${fmtT(r.best)}</td></tr>`;
      }).join("");
  }

  // 通信の様子を1行で出す。**壊れた見本があれば必ず見えるようにする**
  // （版の違う端末どうしでつないだとき、「相手が見えない」理由がこれで判る）
  const diag = `送信 ${mp.seq} ／ 捨てた ${mp.dropped}` + (mp.bad ? ` ／ **壊れた見本 ${mp.bad}**` : "");
  if (diag !== lastDiag) { lastDiag = diag; $$("mpDiag").innerHTML = mp.bad ? `<span class="bad">${diag}</span>` : `<span class="dim">${diag}</span>`; }

  // 全員ゴールしたら結果を出す（一度だけ）
  if (!resultShown && raceOnScreen && raceComplete(rows)) {
    resultShown = true;
    el.classList.remove("min");
    $$("mpResult").innerHTML =
      `<b>レース終了（${mp.laps} 周）</b><br>` +
      rows.map((r) => `${r.pos}. 席${r.slot}${r.me ? "（自分）" : ""} — ` +
        (r.dnf ? "リタイア" : `${r.finLaps || mp.laps}周 / ベスト ${fmtT(r.best)}`)).join("<br>");
    say("全員がゴールしました", "ok");
  }
}

// ---------------- game.js の差し込み口 ----------------
// stepRace の後・syncCars の前に毎フレーム呼ばれる
window.__mpStep = (dt) => {
  try { mp.step(dt, window.__game); }
  catch (e) { if (!window.__mpStep.__warned) { window.__mpStep.__warned = true; say(`差し込みの失敗: ${e.message}`, "bad"); } }
};

// 順位表の更新はフレームより遅く（4Hz）。一時停止中も動かすためタイマーにする
setInterval(() => { try { drawStandings(); } catch { /* 表の失敗はゲームを止めない */ } }, 250);

// 相手がゴールしたら知らせる
mp.onEvent = ((base) => (e) => {
  base(e);
  if (e.kind === "peerFinish") say(`席 ${e.slot} がゴールしました（${e.fin.finLaps}周）`, "ok");
})(mp.onEvent);

say("準備できました。部屋を作るか、コードを入れて入ってください。", "dim");

}
