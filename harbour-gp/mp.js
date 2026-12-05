// HARBOUR GP — オンライン対戦の差し込み（身内むけの試験版）
//
// 【方式（Phase 2 の判断）】**各自が自分の車だけを物理で動かし、その見本（snapshot）を
// 10Hz で送る。**相手の車は受け取った見本の間を補間して置くだけで、物理は回さない。
//
// なぜ入力の同期（lockstep）にしないか: game.js の物理と AI は `Math.random()` を
// 何か所も使う（`lineOff`・ミス・天候）。同じ入力を流しても両者の結果は必ずずれるので、
// 入力だけを配っても「同じレースをしている」ことにならない。
// なぜ完全な権威サーバーにしないか: 部屋サーバー（v7.3）は中継だけを行う設計で、
// 物理を持たない（予算の設計がそれを前提にしている）。
//
// → **各自が自分の車の権威**を持ち、相手は見た目の同期にとどめる「折衷」を採る。
//   この版の限界は README と画面に明記する（当たり判定は自分の車についてだけ正しい）。
//
// game.js には**1行の差し込み口**しか足していない:
//     if (window.__mpStep) window.__mpStep(dt);     // stepRace の後、syncCars の前
// 単機プレイは `window.__mpStep` が null のままなので、まったく変わらない。

// ---------------- 送る速さ（Phase 9 で修正） ----------------
//
// **サーバーは1接続あたり「10秒で15通」を超えると 4429「rate」で切断する**
// （`src/protocol.js` の MSG_WINDOW_MS = 10000 / MAX_MSGS_PER_WINDOW = 15）。
// つまり許されるのは **1.5通/秒** まで。
//
// Phase 7〜8 はここを 10通/秒 にしていた。これは上限の約6.7倍で、
// **実機ならレース開始から約1.7秒で必ず切断される**（15通目で 4429 を受けることを実測）。
// 通し試験で見つからなかったのは、容器の描画が遅く（0.3fps）タイマーが
// 0.3〜0.5通/秒しか動かず、偶然上限の下に収まっていたため。
//
// サーバー側の上限は `protocol.js`（T-9 で凍結）にあり、予算の前提でもあるため触らない。
// **こちら側を 1通/秒 に落とす。**10秒の窓で10通、開始合図や窓の境のぶれに5通の余裕を残す。
// 見た目の滑らかさは下の推測補間（dead reckoning）で補う。
export const SEND_HZ = 1;
const SEND_MS = 1000 / SEND_HZ;
const STALE_MS = 2500;               // この時間だけ見本が来なければ「切れた」とみなす
const LERP = 0.22;                   // 相手の車を見本へ寄せる速さ（1 で瞬間移動）

// 見本の間を埋める推測補間の上限。これより古い見本からは延長しない
// （late な見本で相手の車がコースの外まで飛ぶのを防ぐ）
const EXTRAPOLATE_MAX_MS = 1500;
// 連番がこれ以上さかのぼったら「相手が入り直した」とみなして数え直す（F-4）
const SEQ_RESET_GAP = 30;
// この時間内に続いた開始合図は無視する（F-6）
const START_DEDUP_MS = 5000;

// 受け取った値が使える数かどうか。NaN・無限・数でないものを弾く（F-3）
const fin = (v) => typeof v === "number" && Number.isFinite(v);

// 切断の番号を言葉にする（F-2）。番号の意味は `src/closecodes.js` に合わせる
export function closeReasonText(code, reason = "") {
  const m = {
    4429: "送りすぎで切られました（サーバーの通数制限）",
    4404: "その部屋はもうありません",
    4403: "参加を断られました",
    // 4409 は `closecodes.js` では OTHER_TAB（別の場所から同じ席に接続された）。
    // 「満席」は 4410 ROOM_FULL なので、ここで満席と書くのは誤りだった
    4409: "別の場所（別のタブなど）から同じ席につながれました",
    4410: "部屋の参加枠がいっぱいです",
    4412: "レースが始まっているので、この部屋には入れません",
    4423: "部屋がロックされています",
    1011: "サーバー側で一時的な問題が起きました",
    1006: "通信が途切れました",
    1000: "正常に閉じました",
  };
  // **4401 は理由によって意味がまるで違う**ので、サーバーが付けた reason で分ける。
  // サーバー側は席の身元（slot・pid・世代）が合わない接続をこの番号で閉じる。
  //   stale-seat … 同じ PID が別の接続から入り直したため、こちらが置き換えられた。
  //                別のタブを開いた・「入る」を押し直した・再読み込みした、で日常的に起こる
  //   no-seat   … 席に入る前（joined を受ける前）に送った
  // どちらでもない・reason が無いときは、断定せず中立に説明する
  const t4401 = {
    "stale-seat": "この接続は新しい接続に置き換えられました（別のタブや入り直し）",
    "no-seat": "席に入る前に送信したため切られました",
  };
  const t = code === 4401
    ? (t4401[reason] || "この接続はもう有効ではありません")
    : (m[code] || `切れました（${code}）`);
  return reason ? `${t}（${reason}）` : t;
}

// 通信そのものが成立しなかったとき、fetch は TypeError「Failed to fetch」を投げる。
// 原因は回線の遮断・サーバーの停止・CORS ヘッダの無い応答などで、**番号も理由も付かない**。
// そのまま画面に出すと何も分からないので、ここで日本語に言い換える。
// （2026-11-30 の障害では、この表示のせいで切り分けに時間がかかった）
export const NET_FAIL_TEXT = "サーバーにつながりませんでした（通信が遮断されているか、サーバーが止まっています）";

async function fetchJson(url, init) {
  let r;
  try {
    r = await fetch(url, init);
  } catch {
    throw new Error(NET_FAIL_TEXT);
  }
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

export class MP {
  constructor({ base } = {}) {
    this.base = (base || "http://127.0.0.1:18788").replace(/\/+$/, "");
    this.ws = null;
    this.code = null;
    this.mySlot = null;
    this.peers = new Map();          // slot -> { last, snap, prev, car }
    this.lastSend = 0;
    this.sendTimer = null;
    this.seq = 0;            // 自分が送った見本の連番
    this.dropped = 0;        // 古い・重複で捨てた見本の数
    this.laps = 3;           // レースの周回数（開始の合図で配る）
    this.onEvent = () => {};
    this.started = false;
    this.startAt = 0;                // 開始合図の時刻（performance.now 基準）
    this._assigned = new Map();      // slot -> cars[] の添字
  }

  log(s, kind = "") { this.onEvent({ kind, text: s }); }

  // ---------------- 部屋 ----------------

  async create() {
    const { status, body: j } = await fetchJson(`${this.base}/api/rooms`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (status !== 201) throw new Error(j.error ? `${j.error}` : `HTTP ${status}`);
    this.code = j.code;
    this.log(`部屋を作りました: ${j.display}`, "ok");
    return j;
  }

  async state() {
    if (!this.code) throw new Error("部屋コードがありません");
    return await fetchJson(`${this.base}/api/rooms/${this.code}/state`);
  }

  async extend(seq) {
    return await fetchJson(`${this.base}/api/rooms/${this.code}/extend`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seq }),
    });
  }

  connect(code) {
    this.code = String(code || this.code || "").replace(/-/g, "").toUpperCase();
    if (!this.code) { this.log("部屋コードを入れてください", "bad"); return; }
    if (this.ws) { try { this.ws.close(); } catch { /* 閉じ損ねは無視 */ } }

    const url = `${this.base.replace(/^http/, "ws")}/api/rooms/${this.code}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    this.log("つないでいます…");

    ws.onopen = () => {
      let pid = localStorage.getItem("hgp-pid");
      if (!pid) { pid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random())); localStorage.setItem("hgp-pid", pid); }
      ws.send(JSON.stringify({ t: "join", pid }));
    };

    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === "joined") {
        this.mySlot = m.slot;
        this.log(`席 ${m.slot} に入りました`, "ok");
        this.#startSending();
        this.onEvent({ kind: "seat", slot: m.slot });
      } else if (m.t === "roster") {
        for (const p of m.players) {
          if (p.slot === this.mySlot) continue;
          if (!this.peers.has(p.slot)) this.peers.set(p.slot, { last: 0, snap: null, prev: null, car: null, seq: 0, fin: null });
          // **切れた相手の車はコース上に置き去りにしない**（F-5）。
          // 置き去りにすると、止まった車がレーシングラインに残って自分がぶつかり、
          // ゲーム自身の順位（order()）にも走っていない車が数えられ続ける。
          if (!p.connected) this.releasePeer(p.slot);
        }
        this.onEvent({ kind: "roster", players: m.players, mySlot: this.mySlot });
      } else if (m.t === "g") {
        this.#onGame(m.slot, m.d);
      }
    };

    ws.onclose = (e) => {
      // **送信のタイマーを止める**（F-2）。止めないと切れた後も 100ms ごとに
      // 空回りし続け、次に入り直したとき #startSending が早期 return して
      // 古いタイマーを使い回すことになる。
      if (this.sendTimer) { clearInterval(this.sendTimer); this.sendTimer = null; }
      this.log(closeReasonText(e.code, e.reason), "bad");
      this.onEvent({ kind: "closed", code: e.code, reason: e.reason, text2: closeReasonText(e.code, e.reason) });
    };
    ws.onerror = () => this.log("通信のエラー", "bad");
  }

  close() {
    if (this.sendTimer) { clearInterval(this.sendTimer); this.sendTimer = null; }
    if (this.ws) { try { this.ws.close(); } catch { /* 無視 */ } this.ws = null; }
  }

  // 見本を送る仕事は**フレームから切り離してタイマーで回す。**
  //
  // 理由（通し試験で判明）: game.js は window が blur すると一時停止し、`frame()` の
  // `!paused` の枝に入らなくなるので、**差し込み口も呼ばれなくなる**。送信をそこに置くと、
  // 画面を切り替えただけで自分の車が相手から見て止まり、戻った瞬間に飛ぶ。
  // タイマーなら一時停止中も送り続けられる（相手の画面では滑らかに見える）。
  #startSending() {
    if (this.sendTimer) return;
    this.sendTimer = setInterval(() => {
      const g = window.__game;
      if (!g || !this.ws || this.ws.readyState !== 1) return;
      const me = g.player();
      if (!me) return;
      this.#send({
        k: "snap",
        n: ++this.seq,                                  // 連番。古い・重複した見本を捨てるため
        x: +me.x.toFixed(2), z: +me.z.toFixed(2), h: +me.h.toFixed(3),
        sp: +(me.speed || 0).toFixed(2),
        s: +(me.s || 0).toFixed(1),
        st: g.state(),
        // ---- レースの進行（Phase 8）----
        // **`dist`（通算の走行距離）が順位と周回の源。**game.js の order() と updateHUD() は
        // これだけから周回と順位を出すので、相手の車に正しい dist を入れれば、
        // **ゲーム自身の HUD が自動的に正しくなる**（game.js の計算には手を入れない）。
        d: +(me.dist || 0).toFixed(1),
        fi: !!me.finished,
        ft: me.finished ? +(me.finishTime || 0).toFixed(2) : 0,
        fl: me.finished ? (me.finLaps || 0) : 0,
        pn: +(me.pen || 0).toFixed(1),
        lt: Number.isFinite(me.last) ? +me.last.toFixed(3) : 0,
        bt: Number.isFinite(me.best) ? +me.best.toFixed(3) : 0,
        dn: !!me.dnf,
      });
    }, SEND_MS);
  }

  #send(d) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify({ t: "g", d }));
    return true;
  }

  // ---------------- ゲームの中身 ----------------

  #onGame(slot, d) {
    if (!d || slot === this.mySlot) return;
    if (d.k === "snap") {
      let p = this.peers.get(slot);
      if (!p) { p = { last: 0, snap: null, prev: null, car: null, seq: 0, fin: null }; this.peers.set(slot, p); }

      // **壊れた見本は使わない**（F-3）。位置・向き・速さ・距離のどれかが数でなければ、
      // その見本をまるごと捨てる。1つでも NaN を車に入れると、その車の物理の値が
      // NaN に染まり、描画（syncCars）と順位（order）まで壊れて元に戻らない。
      if (!fin(d.x) || !fin(d.z) || !fin(d.h) || !fin(d.sp) || !fin(d.d)) {
        this.bad = (this.bad || 0) + 1;
        return;
      }

      // 連番で古い見本と重複した見本を捨てる。
      // **ただし連番が大きくさかのぼったら「相手が入り直した」とみなして数え直す**（F-4）。
      // 数え直さないと、相手がページを読み直して連番が1に戻ったとき、
      // 以後の見本がすべて捨てられて **相手が永久に見えなくなる**。
      // 無限や NaN の連番も弾く（一度入れると以後すべて捨てることになる）。
      if (fin(d.n)) {
        const prevSeq = p.seq || 0;
        if (d.n <= prevSeq) {
          if (d.n < prevSeq - SEQ_RESET_GAP) {
            p.seq = d.n; p.fin = null; p.prev = null; p.lastDist = null;   // 入り直し: 数え直す
            this.log(`席 ${slot} が入り直したようです（連番が ${prevSeq} → ${d.n}）`);
          } else {
            this.dropped++; return;                      // ふつうの順序の入れ替わり・重複
          }
        } else {
          p.seq = d.n;
        }
      }
      p.prev = p.snap;
      p.snap = d;
      p.last = performance.now();
      // **ゴールは一度立ったら下げない。**後から届いた古い見本でゴールが消えないようにする
      if (d.fi && !p.fin) {
        p.fin = { finishTime: d.ft, finLaps: d.fl, pen: d.pn, last: d.lt, best: d.bt, at: performance.now() };
        this.onEvent({ kind: "peerFinish", slot, fin: p.fin });
      }
    } else if (d.k === "start") {
      // 開始の合図。**厳密な同期ではない**（往復の遅れの分だけずれる）
      //
      // **続けて届いた合図は無視する**（F-6）。押し間違いや中継の重複で
      // 全員のレースが作り直されてしまうため。
      const now = performance.now();
      if (this._lastStartAt && now - this._lastStartAt < START_DEDUP_MS) {
        this.log(`席 ${slot} の開始合図は重複なので無視しました`);
        return;
      }
      this._lastStartAt = now;
      if (fin(d.laps) && d.laps > 0) this.laps = Math.max(1, Math.min(50, d.laps | 0));
      this.onEvent({ kind: "start", from: slot, delayMs: fin(d.inMs) ? d.inMs : 0, laps: this.laps });
    }
  }

  // 次のレースを始めるときに、前のレースの控えを捨てる（F-9）。
  //
  // これをしないと、**2回目のレースで前のレースのゴールが残ったまま**になる:
  // 相手は開始と同時に「ゴール済み（前のタイム）」として順位に出て、
  // レース完了の判定もすぐ立ってしまう。連番も前の続きのままだと、
  // 作り直した相手の 1 からの見本がすべて捨てられる。
  // **席の割り当て（_assigned）と相手の一覧は残す**（同じ車を使い続けるため）。
  resetRace() {
    for (const p of this.peers.values()) {
      p.fin = null;
      p.snap = null;
      p.prev = null;
      p.seq = 0;
      p.last = 0;
      p.lastDist = null;
    }
    this.seq = 0;
    this.dropped = 0;
    this.bad = 0;
    this._lastStartAt = 0;
    this.log("前のレースの控えを捨てました（次のレースの準備）");
  }

  // 相手が去ったときに、割り当てていた車を手放す（F-5）。
  // 車は**もともと AI の車**なので、印を外せばそのまま AI が運転を再開する。
  // 止まったままコースに残すと、自分がぶつかる障害物になり、
  // ゲーム自身の順位（order()）にも走っていない車が数えられ続ける。
  releasePeer(slot) {
    const i = this._assigned.get(slot);
    if (i !== undefined && this._lastCars && this._lastCars[i]) {
      const car = this._lastCars[i];
      car.__mpRemote = false;
      car.thr = 0; car.brk = 0; car.steer = 0;       // AI が次のフレームから作り直す
    }
    this._assigned.delete(slot);
    this.peers.delete(slot);
    this.log(`席 ${slot} の車を AI に戻しました`);
  }

  // レースの開始を他の席へ知らせる
  // 試験用: 受信処理を外から呼ぶ（本物の WebSocket を張らずに、重複・順序の扱いを試すため）。
  // window.__bot や window.__simulate と同じ「試験用の入口」で、本番の経路は変えない。
  __testRecv(slot, d) { this.#onGame(slot, d); }

  // レースの開始を他の席へ知らせる。**周回数も一緒に配る**（両者が同じ LAPS を使うため）
  sendStart(inMs = 1500, laps = this.laps) {
    this.laps = laps;
    return this.#send({ k: "start", inMs, laps });
  }

  // ---------------- 毎フレームの処理（game.js の差し込み口から呼ばれる） ----------------
  //
  // 役目は2つだけ:
  //   (1) 自分の車の見本を 10Hz で送る
  //   (2) 相手の席に割り当てた車を、受け取った見本へ寄せる（物理は回さない）
  step(dt, g) {
    if (!g) return;
    const cars = g.cars();
    const me = g.player();
    if (!cars || !cars.length || !me) return;

    const now = performance.now();
    this._lastCars = cars;        // releasePeer が車を手放すときに使う（F-5）

    // 自分の見本を送るのは #startSending のタイマー（一時停止中も送るため）。
    // ここでは**相手の車を置く仕事だけ**を行う。

    // 相手の車を置く
    for (const [slot, p] of this.peers) {
      if (!p.snap) continue;
      if (now - p.last > STALE_MS) continue;          // 古い見本は使わない（置き去りにする）

      const car = this.#carFor(slot, cars, me);
      if (!car) continue;

      // 見本へ寄せる。ふだんは補間するが、**初めての見本と、離れすぎている時は直に置く。**
      //
      // 理由（通し試験で判明）: 相手の席に割り当てる車はもともと AI の車で、
      // グリッドの別の場所にいる。補間だけに任せると 100m 以上の差を少しずつ詰めることになり、
      // 画面の遅い端末では「相手の車がコースを斜めに滑ってくる」ように見える。
      // **見本の間を推測で埋める（dead reckoning）。**
      //
      // Phase 9 で送る速さを 1通/秒 に落としたため（サーバーの通数制限）、
      // 見本だけに寄せると相手の車が1秒ごとに跳ぶ。最後に判っていた速さと向きから
      // 「いまどこに居るはず」を出して、そこへ寄せる。
      // 古すぎる見本からは延長しない（遅れて届いた見本で車が飛ばないように）。
      const age = Math.min(Math.max(now - p.last, 0), EXTRAPOLATE_MAX_MS) / 1000;
      const tx = p.snap.x + Math.sin(p.snap.h) * p.snap.sp * age;
      const tz = p.snap.z + Math.cos(p.snap.h) * p.snap.sp * age;

      const far = Math.hypot(tx - car.x, tz - car.z);
      if (p.prev === null || far > 30 || !fin(car.x) || !fin(car.z)) {
        car.x = tx; car.z = tz; car.h = p.snap.h;
      } else {
        car.x += (tx - car.x) * LERP;
        car.z += (tz - car.z) * LERP;
      }
      // 向きは −π〜π をまたぐので差を正規化してから寄せる
      let dh = p.snap.h - car.h;
      if (!fin(dh)) { car.h = p.snap.h; dh = 0; }
      while (dh > Math.PI) dh -= Math.PI * 2;
      while (dh < -Math.PI) dh += Math.PI * 2;
      car.h += dh * LERP;
      car.speed = p.snap.sp;
      // ---- 進行の値（Phase 8）----
      // dist を入れると game.js の order() と HUD が相手の周回・順位を正しく出す。
      // **距離も推測で延長する**（しないと周回と順位が最大1秒ぶん遅れて見える）。
      //
      // ただし**小さな後退は抑える**。相手が急ブレーキを踏むと推測が行き過ぎ、
      // 次の見本で距離が少し戻る。周回は floor(dist / L) + 1 で出るので、
      // ちょうど周回の境目で戻ると HUD の周回数が一瞬巻き戻って見える。
      // 大きく減ったときは「レースの作り直し」なのでそのまま受け入れる。
      // 比べるのは **こちらが前回入れた値（p.lastDist）**。car.dist を見てはいけない:
      // 相手に割り当てる車はもともと AI が走らせていたので、乗っ取った直後の car.dist は
      // 相手とは無関係な値で、それと比べると相手の本当の位置へ寄れなくなる。
      const want = p.snap.d + p.snap.sp * age;
      const prev = p.lastDist;
      car.dist = (fin(prev) && want < prev && prev - want < 50) ? prev : want;
      p.lastDist = car.dist;
      if (p.fin) {
        // ゴール済み。**一度立てたら下げない**。ゴール後は推測で距離を延ばさない
        car.dist = p.snap.d;
        car.finished = true;
        car.finishTime = p.fin.finishTime;
        car.finLaps = p.fin.finLaps;
        car.pen = p.fin.pen;
      } else {
        car.finished = !!p.snap.fi;
      }
      if (Number.isFinite(p.snap.lt) && p.snap.lt > 0) car.last = p.snap.lt;
      if (Number.isFinite(p.snap.bt) && p.snap.bt > 0) car.best = p.snap.bt;
      car.thr = 0; car.brk = 0; car.steer = 0;
      car.dnf = !!p.snap.dn; car.spinT = 0;
      if (fin(p.snap.s)) car.s = p.snap.s;
      car.__mpRemote = true;

      // **二重の守り**（F-3）。受信時に弾いているが、計算の途中で数でない値が
      // 生じていないかを最後にもう一度見る。壊れていたら直前の見本を捨てて、
      // 車を見本の位置へ素のまま置き直す（NaN を残したままにしない）。
      if (!fin(car.x) || !fin(car.z) || !fin(car.h) || !fin(car.speed) || !fin(car.dist)) {
        car.x = fin(p.snap.x) ? p.snap.x : 0;
        car.z = fin(p.snap.z) ? p.snap.z : 0;
        car.h = fin(p.snap.h) ? p.snap.h : 0;
        car.speed = fin(p.snap.sp) ? p.snap.sp : 0;
        car.dist = fin(p.snap.d) ? p.snap.d : 0;
        this.bad = (this.bad || 0) + 1;
      }
      // 物理の速度は見本の向きと速さから作り直す（AI の操作を上書きする）。
      // **守りの後に行う**ので、NaN が速度に残らない
      car.vx = Math.sin(car.h) * car.speed;
      car.vz = Math.cos(car.h) * car.speed;
    }
  }

  // 席 → cars[] の車を1対1で割り当てる。自分の車は除く。
  // **AI の車を相手の車として使い回す**（新しい車を作らないので、描画も HUD もそのまま動く）
  #carFor(slot, cars, me) {
    if (this._assigned.has(slot)) return cars[this._assigned.get(slot)] || null;
    const used = new Set(this._assigned.values());
    for (let i = 0; i < cars.length; i++) {
      if (cars[i] === me || used.has(i)) continue;
      this._assigned.set(slot, i);
      this.log(`席 ${slot} を ${cars[i].code ?? ("#" + i)} の車に割り当てました`);
      return cars[i];
    }
    return null;
  }

  // 相手として使っている車の一覧（HUD の表示用）
  remoteCars(cars) {
    const out = [];
    for (const [slot, i] of this._assigned) if (cars[i]) out.push({ slot, car: cars[i] });
    return out;
  }
}

// ============================================================ 順位の計算（Phase 8）
//
// **人間のプレイヤーだけの順位**を、同期した値だけから出す。
// 同じ入力（自分の dist と、相手の見本の dist）から同じ手順で並べるので、
// **両方の画面で必ず同じ結果になる。**
//
// 並べ方は game.js の order() と同じ考え方に合わせる:
//   1. リタイア（dnf）は最後
//   2. 両方ゴール済み → 周回数の多い順 → （ゴール時刻 + ペナルティ）の早い順
//   3. 片方だけゴール済み → ゴールした方が前（同じ周回なら）
//   4. どちらも走行中 → dist の大きい順
//
// **game.js の order() は書き換えない。**あちらはローカルの AI も含めた全車の順位を出し、
// こちらは人間だけの順位を出す。用途が違う（§限界 を参照）。
export function standings(mp, game) {
  const rows = [];
  const me = game && game.player ? game.player() : null;
  const LAPS = mp.laps || 3;
  const L = game && game.L ? game.L : 1;

  if (me) {
    rows.push({
      slot: mp.mySlot, me: true,
      dist: me.dist || 0,
      finished: !!me.finished,
      finLaps: me.finished ? (me.finLaps || LAPS) : 0,
      finishTime: me.finished ? (me.finishTime || 0) : 0,
      pen: me.pen || 0,
      last: Number.isFinite(me.last) ? me.last : 0,
      best: Number.isFinite(me.best) ? me.best : 0,
      dnf: !!me.dnf,
      stale: false,
    });
  }
  for (const [slot, p] of mp.peers) {
    if (!p.snap) continue;
    rows.push({
      slot, me: false,
      dist: p.snap.d || 0,
      finished: !!(p.fin || p.snap.fi),
      finLaps: p.fin ? (p.fin.finLaps || LAPS) : 0,
      finishTime: p.fin ? (p.fin.finishTime || 0) : 0,
      pen: p.fin ? (p.fin.pen || 0) : (p.snap.pn || 0),
      last: p.snap.lt || 0,
      best: p.snap.bt || 0,
      dnf: !!p.snap.dn,
      stale: performance.now() - p.last > 2500,       // 見本が途切れている（切断の疑い）
    });
  }

  rows.sort((a, b) => {
    if (!!a.dnf !== !!b.dnf) return a.dnf ? 1 : -1;
    if (a.finished && b.finished) {
      return ((b.finLaps || LAPS) - (a.finLaps || LAPS))
          || ((a.finishTime + a.pen) - (b.finishTime + b.pen))
          || (a.slot - b.slot);                        // それでも同じなら席の番号で決める（必ず同じ並びになる）
    }
    if (a.finished || b.finished) {
      // **game.js:1589 の order() と同じ式にそろえる。**
      // ここを「ゴール済みなら必ず前」にしてしまうと、周回遅れでゴール扱いになった車
      // （game.js:3636 の F1 の規則）が、周回の進んでいる走行中の車より前に出てしまい、
      // ゲーム自身の HUD の順位と食い違う。周回を同じ尺度（周×L）で比べる。
      const key = (o) => (o.finished ? (o.finLaps || LAPS) * L : (Math.floor(o.dist / L) + 1) * L - 0.5);
      return (key(b) - key(a)) || (a.slot - b.slot);
    }
    return (b.dist - a.dist) || (a.slot - b.slot);
  });

  return rows.map((r, i) => ({
    ...r,
    pos: i + 1,
    lap: r.finished ? (r.finLaps || LAPS) : Math.max(1, Math.min(LAPS, Math.floor(r.dist / L) + 1)),
  }));
}

// 全員がゴールしたか（リタイアは除く）。結果表を出す合図に使う
export function raceComplete(rows) {
  const live = rows.filter((r) => !r.dnf);
  return live.length > 0 && live.every((r) => r.finished);
}
