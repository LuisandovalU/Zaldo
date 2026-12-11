/**
 * La Bocina Zaldo: la chicharra del mostrador.
 *
 * En otros países el negocio que cobra con QR tiene una bocina que suena y
 * dice el monto en cuanto cae el pago. Aquí es una página que se abre en
 * cualquier celular viejo o tablet del mostrador: suena el «ding» de Zaldo
 * (el mismo del video) y una voz dice «Recibiste 350 pesos».
 *
 * Solo suena con dinero que CoDi ya confirmó: una captura de pantalla no la
 * hace sonar. Si no sonó, no cayó.
 *
 * Ve solo montos y horas (ni clientes ni conceptos), entra con un link firmado
 * que dura un año y deja de valer con «cerrar en todos lados».
 */
import type { FlowDeps } from "../flows.js";
import { mexicoDayStart } from "../money.js";
import { bocinaOwner } from "./acceso.js";

export interface BocinaRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | undefined>;
}

export interface BocinaReply {
  status: number;
  type: string;
  body: string;
}

function json(status: number, value: unknown): BocinaReply {
  return { status, type: "application/json; charset=utf-8", body: JSON.stringify(value) };
}

/** Los pagos que se le mandan a la bocina en una sola respuesta. */
const MAX_NEW = 20;

/** Lo que la bocina necesita saber: los pagos nuevos desde la última vez, y cómo va el día. */
export function bocinaFeed(flows: FlowDeps, owner: string, since: number, now: number) {
  const start = mexicoDayStart(now);
  const paid = flows.store
    .listCharges(owner)
    .filter((charge) => charge.status === "paid" && typeof charge.paidAt === "number")
    .sort((a, b) => (a.paidAt ?? 0) - (b.paidAt ?? 0));
  const cents = (charge: (typeof paid)[number]) => charge.amountCents + (charge.tipCents ?? 0);
  const today = paid.filter((charge) => (charge.paidAt ?? 0) >= start);
  const out = (charge: (typeof paid)[number]) => ({ id: charge.id, cents: cents(charge), at: charge.paidAt });
  const profile = flows.store.getProfile(owner);
  return {
    now,
    business: profile.business ?? profile.name ?? null,
    today: { cents: today.reduce((sum, charge) => sum + cents(charge), 0), count: today.length },
    recent: today.slice(-5).reverse().map(out),
    pagos: since > 0 ? paid.filter((charge) => (charge.paidAt ?? 0) > since).slice(-MAX_NEW).map(out) : [],
  };
}

/** GET /bocina, /bocina/app.js, /bocina/app.css y /bocina/api/pagos. */
export function handleBocina(flows: FlowDeps, request: BocinaRequest): BocinaReply | null {
  const { method, path } = request;
  if (method !== "GET") return path === "/bocina" || path.startsWith("/bocina/") ? json(405, { ok: false }) : null;
  if (path === "/bocina" || path === "/bocina/") return { status: 200, type: "text/html; charset=utf-8", body: BOCINA_HTML };
  if (path === "/bocina/app.js") return { status: 200, type: "text/javascript; charset=utf-8", body: BOCINA_JS };
  if (path === "/bocina/app.css") return { status: 200, type: "text/css; charset=utf-8", body: BOCINA_CSS };
  if (path !== "/bocina/api/pagos") return null;
  const now = flows.now();
  const owner = bocinaOwner(flows, request.headers.authorization, now);
  if (!owner) return json(401, { ok: false, error: "sin_bocina" });
  const since = Number(request.query.desde);
  return json(200, { ok: true, ...bocinaFeed(flows, owner, Number.isFinite(since) && since > 0 ? since : 0, now) });
}

export const BOCINA_HTML = `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#07090c">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>Bocina · Zaldo</title>
<link rel="icon" type="image/png" href="/assets/zaldo-cube.png">
<link rel="stylesheet" href="/bocina/app.css?v=1">
</head><body>
<main id="app" aria-live="assertive">
  <header class="top"><img src="/assets/zaldo-cube.png" alt="" width="28" height="28"><span id="biz">Bocina Zaldo</span><span id="state" class="state">Apagada</span></header>
  <section id="arm" class="arm">
    <h1>Bocina Zaldo</h1>
    <p>Suena y te dice el monto en cuanto cae un pago. Solo suena con dinero que CoDi ya confirmó: si no sonó, no cayó.</p>
    <button id="go" class="go" type="button">Toca para activar la bocina</button>
    <p class="small">Deja esta pantalla abierta en el mostrador, con el volumen arriba.</p>
  </section>
  <section id="live" class="live" hidden>
    <p id="label" class="label">Esperando pagos…</p>
    <p id="amount" class="amount">$0.00</p>
    <p id="when" class="when"></p>
  </section>
  <section id="bad" class="arm" hidden>
    <h1>Este link ya no vale</h1>
    <p>Pídele a Zaldo por WhatsApp «mi bocina» y abre el link nuevo en este celular.</p>
  </section>
  <footer id="foot" class="foot" hidden>
    <div><span class="muted">Hoy</span> <b id="total">$0.00</b> <span id="count" class="muted"></span></div>
    <ol id="list" class="list"></ol>
    <button id="test" class="test" type="button">Probar sonido</button>
  </footer>
</main>
<script src="/bocina/app.js?v=1" defer></script>
</body></html>`;

export const BOCINA_CSS = `*{box-sizing:border-box}[hidden]{display:none!important}
html,body{margin:0;height:100%;background:#07090c;color:#f4f1ea;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{min-height:100%;display:flex;flex-direction:column;padding:max(16px,env(safe-area-inset-top)) 20px max(20px,env(safe-area-inset-bottom))}
.top{display:flex;align-items:center;gap:10px;font-weight:700;font-size:17px}
.top img{border-radius:8px}
.state{margin-left:auto;font-size:13px;font-weight:600;padding:6px 12px;border-radius:999px;background:#1b1f26;color:#9aa3af}
.state.on{background:#0f2e22;color:#3ddc97}.state.on::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:#3ddc97;margin-right:7px;animation:pulse 1.6s infinite}
.state.off{background:#3a1717;color:#ff8a80}
@keyframes pulse{50%{opacity:.25}}
.arm{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;max-width:520px;margin:0 auto;gap:6px}
.arm h1{font-size:clamp(28px,7vw,44px);margin:0 0 6px;letter-spacing:-.02em}
.arm p{color:#b8bec8;font-size:17px;line-height:1.45;margin:0 0 14px}
.go{border:0;border-radius:999px;background:#3ddc97;color:#04130c;font-size:20px;font-weight:800;padding:20px 34px;cursor:pointer;box-shadow:0 10px 40px rgba(61,220,151,.25)}
.go:active{transform:scale(.98)}
.small{font-size:14px!important;color:#7b8491!important}
.live{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center}
.label{margin:0;font-size:clamp(18px,4.5vw,26px);color:#9aa3af;font-weight:600}
.amount{margin:6px 0;font-size:clamp(64px,19vw,180px);font-weight:800;letter-spacing:-.04em;line-height:1;font-variant-numeric:tabular-nums}
.when{margin:0;color:#7b8491;font-size:16px;min-height:1.2em}
.live.paid .label{color:#3ddc97}.live.paid .amount{color:#3ddc97;animation:pop .6s cubic-bezier(.2,1.4,.4,1)}
@keyframes pop{0%{transform:scale(.7);opacity:0}100%{transform:scale(1);opacity:1}}
.foot{border-top:1px solid #1b1f26;padding-top:14px;display:grid;gap:10px;font-size:16px}
.foot b{font-size:20px;font-variant-numeric:tabular-nums}
.muted{color:#7b8491}
.list{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.list li{display:flex;justify-content:space-between;gap:12px;color:#c9ced6;font-variant-numeric:tabular-nums}
button{font-family:inherit}
.test{justify-self:start;background:transparent;color:#9aa3af;border:1px solid #2a2f38;border-radius:999px;padding:9px 16px;font-size:14px;cursor:pointer}
@media (min-width:860px){.foot{grid-template-columns:auto 1fr auto;align-items:center}.list{grid-auto-flow:column;justify-content:center;gap:22px}}`;

export const BOCINA_JS = `(function () {
  "use strict";
  var KEY = "zaldo.bocina";
  var EVERY_MS = 4000;
  var $ = function (id) { return document.getElementById(id); };
  var token = readToken();
  var since = 0;
  var seen = {};
  var ctx = null;
  var lock = null;
  var timer = null;
  var queue = [];
  var playing = false;
  var failures = 0;

  function readToken() {
    var match = /[#&]k=([A-Za-z0-9_.-]+)/.exec(location.hash);
    if (match) {
      try { localStorage.setItem(KEY, match[1]); } catch (e) {}
      history.replaceState(null, "", location.pathname);
      return match[1];
    }
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function money(cents) {
    return "$" + (cents / 100).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /** "350 pesos", "un peso con 50 centavos": como lo diría una persona. */
  function spoken(cents) {
    var pesos = Math.floor(cents / 100);
    var rest = cents % 100;
    var main = pesos === 1 ? "un peso" : pesos + " pesos";
    if (!pesos) return rest === 1 ? "un centavo" : rest + " centavos";
    return rest ? main + " con " + rest + " centavos" : main;
  }

  function clock(at) {
    return new Date(at).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit", timeZone: "America/Mexico_City" });
  }

  function setState(text, kind) {
    var el = $("state");
    el.textContent = text;
    el.className = "state" + (kind ? " " + kind : "");
  }

  /** El «ding» de Zaldo, el mismo del video: un golpecito grave y un tono brillante con su octava. */
  function ding() {
    if (!ctx) return;
    var t0 = ctx.currentTime + 0.02;
    var out = ctx.createGain();
    out.gain.value = 0.9;
    out.connect(ctx.destination);
    var echo = ctx.createDelay(0.5);
    echo.delayTime.value = 0.08;
    var back = ctx.createGain();
    back.gain.value = 0.3;
    var wet = ctx.createGain();
    wet.gain.value = 0.22;
    echo.connect(back);
    back.connect(echo);
    echo.connect(wet);
    wet.connect(out);
    function tone(freq, peak, decay, length) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(peak, t0 + 0.0015);
      gain.gain.setTargetAtTime(0.0001, t0 + 0.0015, 1 / decay);
      osc.connect(gain);
      gain.connect(out);
      gain.connect(echo);
      osc.start(t0);
      osc.stop(t0 + length);
    }
    tone(150, 0.35, 90, 0.08);
    tone(2349.3, 0.6, 8, 0.9);
    tone(4698.6, 0.072, 38, 0.3);
  }

  function voice(text) {
    if (!("speechSynthesis" in window)) return;
    var say = new SpeechSynthesisUtterance(text);
    say.lang = "es-MX";
    var voices = window.speechSynthesis.getVoices();
    var pick = voices.filter(function (v) { return /^es[-_]MX/i.test(v.lang); })[0] || voices.filter(function (v) { return /^es/i.test(v.lang); })[0];
    if (pick) say.voice = pick;
    say.rate = 1;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(say);
  }

  function announce(item) {
    queue.push(item);
    if (!playing) next();
  }

  function next() {
    var item = queue.shift();
    if (!item) { playing = false; return; }
    playing = true;
    var live = $("live");
    live.classList.remove("paid");
    void live.offsetWidth;
    live.classList.add("paid");
    $("label").textContent = item.test ? "Prueba de sonido" : "¡Ya cayó!";
    $("amount").textContent = money(item.cents);
    $("when").textContent = clock(item.at);
    ding();
    setTimeout(function () { voice((item.test ? "Prueba. " : "") + "Recibiste " + spoken(item.cents)); }, 450);
    setTimeout(next, 3200);
  }

  function render(data) {
    if (data.business) $("biz").textContent = data.business;
    $("total").textContent = money(data.today.cents);
    $("count").textContent = data.today.count === 1 ? "1 pago" : data.today.count + " pagos";
    var list = $("list");
    while (list.firstChild) list.removeChild(list.firstChild);
    data.recent.forEach(function (item) {
      var li = document.createElement("li");
      var when = document.createElement("span");
      when.textContent = clock(item.at);
      var amount = document.createElement("b");
      amount.textContent = money(item.cents);
      li.appendChild(when);
      li.appendChild(amount);
      list.appendChild(li);
    });
    if (!playing && !queue.length && data.recent[0] && $("label").textContent === "Esperando pagos…") {
      $("label").textContent = "Último pago";
      $("amount").textContent = money(data.recent[0].cents);
      $("when").textContent = clock(data.recent[0].at);
    }
  }

  function poll() {
    clearTimeout(timer);
    fetch("/bocina/api/pagos?desde=" + since, { headers: { Authorization: "Bearer " + token }, cache: "no-store" })
      .then(function (res) {
        if (res.status === 401) throw new Error("sin_bocina");
        if (!res.ok) throw new Error("red");
        return res.json();
      })
      .then(function (data) {
        failures = 0;
        setState("Escuchando pagos", "on");
        var first = since === 0;
        data.recent.forEach(function (item) { if (first) seen[item.id] = true; });
        data.pagos.forEach(function (item) {
          if (seen[item.id]) return;
          seen[item.id] = true;
          announce(item);
        });
        since = Math.max(since, data.now - 1000);
        data.pagos.forEach(function (item) { since = Math.max(since, item.at); });
        render(data);
        timer = setTimeout(poll, EVERY_MS);
      })
      .catch(function (error) {
        if (error && error.message === "sin_bocina") return expired();
        failures += 1;
        setState("Sin conexión, reintentando", "off");
        timer = setTimeout(poll, Math.min(30000, EVERY_MS * (failures + 1)));
      });
  }

  function expired() {
    try { localStorage.removeItem(KEY); } catch (e) {}
    $("arm").hidden = true;
    $("live").hidden = true;
    $("foot").hidden = true;
    $("bad").hidden = false;
    setState("Sin acceso", "off");
  }

  function keepAwake() {
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible") return;
    navigator.wakeLock.request("screen").then(function (sentinel) { lock = sentinel; }).catch(function () {});
  }

  function start() {
    var Audio = window.AudioContext || window.webkitAudioContext;
    if (Audio) {
      ctx = new Audio();
      if (ctx.resume) ctx.resume();
    }
    $("arm").hidden = true;
    $("live").hidden = false;
    $("foot").hidden = false;
    ding();
    setTimeout(function () { voice("Bocina lista"); }, 450);
    keepAwake();
    poll();
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && ctx) {
      if (ctx.resume) ctx.resume();
      if (!lock || lock.released) keepAwake();
      poll();
    }
  });

  if (!token) return expired();
  if ("speechSynthesis" in window) window.speechSynthesis.getVoices();
  $("go").addEventListener("click", start);
  $("test").addEventListener("click", function () { announce({ cents: 35000, at: Date.now(), test: true }); });
})();
`;
