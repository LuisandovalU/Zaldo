/* Panel de Zaldo. Sin dependencias: todo se arma con nodos y textContent, nunca con HTML en texto. */
(function () {
  "use strict";

  var KEY = "zaldo.panel.v1";
  var TZ = "America/Mexico_City";
  var POLL_MS = 15000;
  var BOT = document.body.getAttribute("data-bot") || "525649774094";

  var WIDGET_NAMES = {
    hoy: "Resumen de hoy",
    meta: "Meta del día",
    ventas: "Ventas de 14 días",
    atajos: "Pregúntale a Zaldo",
    recientes: "Cobros recientes",
    porcobrar: "Por cobrar y fiado",
    gastos: "Gastos del mes",
    clientes: "Mejores clientes",
    recurrentes: "Cobros recurrentes",
    plan: "Mi plan",
    mostrador: "Página de mostrador",
  };
  var ACCENTS = [
    { id: "tinta", name: "Tinta", color: "#0a0a0c" },
    { id: "esmeralda", name: "Esmeralda", color: "#0f7b5a" },
    { id: "cobalto", name: "Cobalto", color: "#2453d6" },
    { id: "uva", name: "Uva", color: "#6d3fd1" },
    { id: "coral", name: "Coral", color: "#c4472c" },
    { id: "ambar", name: "Ámbar", color: "#a8650b" },
  ];
  var STATUS = {
    paid: "Pagado",
    pending: "Esperando pago",
    awaiting_confirm: "Por confirmar",
    expired: "Venció",
    cancelled: "Cancelado",
    failed: "No salió",
  };
  var METHOD = { push: "Notificación CoDi", qr: "QR", link: "Link de pago" };
  var FREQ = { semanal: "cada semana", quincenal: "cada quincena", mensual: "cada mes" };
  var CATEGORIES = ["insumos", "renta", "servicios", "sueldos", "transporte", "publicidad", "comida", "otros"];
  var PERIODS = [
    { id: "hoy", name: "Hoy" },
    { id: "ayer", name: "Ayer" },
    { id: "semana", name: "Semana" },
    { id: "mes", name: "Mes" },
    { id: "mes_pasado", name: "Mes pasado" },
  ];
  var ROUTES = ["inicio", "cobros", "caja", "clientes", "catalogo", "ajustes", "mas"];
  var SUGGEST = ["Corte de hoy", "¿Quién me debe?", "Mis últimos pagos", "Dame mi QR fijo", "¿Qué puedes hacer?"];

  var state = {
    session: null,
    data: null,
    chat: [],
    chatLoaded: false,
    chatOpen: false,
    sending: false,
    route: "inicio",
    editing: false,
    cobros: { q: "", status: "todos", limit: 60 },
    clientesQ: "",
    period: "hoy",
    online: true,
    lastLoad: 0,
    photoV: null,
    photoUrl: null,
  };

  /* ── Utilidades ───────────────────────────────────────────────── */

  var money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
  var moneyShort = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", maximumFractionDigits: 0 });
  function mxn(cents) {
    return money.format((cents || 0) / 100);
  }
  function mxnShort(cents) {
    var pesos = (cents || 0) / 100;
    if (Math.abs(pesos) >= 10000) return "$" + (pesos / 1000).toFixed(pesos >= 100000 ? 0 : 1).replace(/\.0$/, "") + "k";
    return moneyShort.format(pesos);
  }
  var fmtDay = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, day: "numeric", month: "short" });
  var fmtDayLong = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
  var fmtTime = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  var fmtKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  var fmtWeek = new Intl.DateTimeFormat("es-MX", { timeZone: TZ, weekday: "narrow" });
  function dayKey(at) {
    return fmtKey.format(new Date(at));
  }
  function dayName(at) {
    var now = Date.now();
    if (dayKey(at) === dayKey(now)) return "Hoy";
    if (dayKey(at) === dayKey(now - 864e5)) return "Ayer";
    return upperFirst(fmtDayLong.format(new Date(at)));
  }
  function when(at) {
    if (!at) return "";
    var now = Date.now();
    if (dayKey(at) === dayKey(now)) return "hoy " + fmtTime.format(new Date(at));
    if (dayKey(at) === dayKey(now - 864e5)) return "ayer " + fmtTime.format(new Date(at));
    return fmtDay.format(new Date(at)) + " " + fmtTime.format(new Date(at));
  }
  function initials(name) {
    var parts = String(name || "?")
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return "?";
    return ((parts[0][0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] || "" : "")).toUpperCase();
  }
  function phoneText(phone) {
    var d = String(phone || "").replace(/\D/g, "");
    if (d.length === 10) return d.slice(0, 2) + " " + d.slice(2, 6) + " " + d.slice(6);
    return phone || "";
  }
  function fold(text) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase();
  }
  function upperFirst(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }
  function pesosText(cents) {
    var pesos = (cents || 0) / 100;
    return pesos % 1 === 0 ? String(pesos) : pesos.toFixed(2);
  }

  /** h("div", {class: "x", onclick: fn}, hijo, "texto", [más hijos]) */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var name in attrs) {
        var value = attrs[name];
        if (value === null || value === undefined || value === false) continue;
        if (name.slice(0, 2) === "on" && typeof value === "function") el.addEventListener(name.slice(2), value);
        else if (name === "class") el.className = value;
        else if (name === "text") el.textContent = value;
        // Por CSSOM: la CSP del panel no deja pasar un atributo style escrito como texto.
        else if (name === "style") el.style.cssText = value;
        else if (name === "value") el.value = value;
        else if (value === true) el.setAttribute(name, "");
        else el.setAttribute(name, String(value));
      }
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      for (var i = 0; i < child.length; i++) add(el, child[i]);
      return;
    }
    el.appendChild(typeof child === "object" ? child : document.createTextNode(String(child)));
  }
  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  var SVG = "http://www.w3.org/2000/svg";
  function s(tag, attrs) {
    var el = document.createElementNS(SVG, tag);
    for (var name in attrs || {}) el.setAttribute(name, String(attrs[name]));
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]);
    return el;
  }

  var ICONS = {
    home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
    list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
    wallet: "M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zm13 7h.01",
    users: "M16 20v-1.5A3.5 3.5 0 0 0 12.5 15h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zm10 9v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.15a3.5 3.5 0 0 1 0 6.7",
    tag: "M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9zM7.5 7.5h.01",
    gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.5 7.5 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.5 7.5 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
    spark: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
    plus: "M12 5v14M5 12h14",
    send: "M5 12h14M13 6l6 6-6 6",
    close: "M6 6l12 12M18 6 6 18",
    copy: "M9 9h10v10H9zM5 15V5h10",
    share: "M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6",
    chevron: "M9 6l6 6-6 6",
    up: "M12 19V5M6 11l6-6 6 6",
    down: "M12 5v14M6 13l6 6 6-6",
    eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    eyeoff: "M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2",
    search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm9 2-4-4",
    download: "M12 4v11M7 10l5 5 5-5M5 20h14",
    logout: "M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l4-4-4-4M14 12H4",
    more: "M5 12h.01M12 12h.01M19 12h.01",
    check: "M5 12.5l4.5 4.5L19 7",
    alert: "M12 8v5M12 16.5h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
    bank: "M3 10h18M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18M12 3l9 5H3z",
    note: "M5 4h10l4 4v12H5zM14 4v5h5M8 13h8M8 17h5",
    bolt: "M13 2 4 14h7l-1 8 9-12h-7z",
    edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
    trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
    repeat: "M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3",
    nfc: "M6 8.5a6 6 0 0 1 0 7M9.5 6a10 10 0 0 1 0 12M13 3.5a14 14 0 0 1 0 17M17 8l2 2-2 2",
    arrowUp: "M7 17 17 7M8 7h9v9",
    arrowDown: "M7 7l10 10M17 8v9H8",
    lock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11",
    star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z",
    speaker: "M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7M19.5 5.5a9 9 0 0 1 0 13",
  };
  function icon(name, size) {
    var px = size || 20;
    return s(
      "svg",
      { viewBox: "0 0 24 24", width: px, height: px, fill: "none", stroke: "currentColor", "stroke-width": 1.9, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      s("path", { d: ICONS[name] || ICONS.more }),
    );
  }

  /* ── Texto de Zaldo: *negritas*, _cursivas_, ~tachado~, `mono`, citas, listas y links ─ */
  var INLINE = /(https?:\/\/[^\s<>"]+|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|`[^`\n]+`)/g;
  function inline(text) {
    var out = [];
    var last = 0;
    String(text).replace(INLINE, function (match, _g, offset) {
      if (offset > last) out.push(text.slice(last, offset));
      var c = match[0];
      if (match.slice(0, 4) === "http") {
        var url = match.replace(/[.,;:!?)]+$/, "");
        out.push(h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: url }));
        if (url.length < match.length) out.push(match.slice(url.length));
      } else if (c === "*") out.push(h("b", { text: match.slice(1, -1) }));
      else if (c === "_") out.push(h("i", { text: match.slice(1, -1) }));
      else if (c === "~") out.push(h("s", { text: match.slice(1, -1) }));
      else out.push(h("code", { text: match.slice(1, -1) }));
      last = offset + match.length;
      return match;
    });
    if (last < text.length) out.push(text.slice(last));
    return out;
  }
  function richText(text) {
    var frag = document.createDocumentFragment();
    var lines = String(text || "").split("\n");
    var list = null;
    lines.forEach(function (line, index) {
      if (/^\s*[-•]\s+/.test(line)) {
        if (!list) {
          list = h("ul");
          frag.appendChild(list);
        }
        list.appendChild(h("li", null, inline(line.replace(/^\s*[-•]\s+/, ""))));
        return;
      }
      list = null;
      if (/^>\s?/.test(line)) {
        frag.appendChild(h("blockquote", null, inline(line.replace(/^>\s?/, ""))));
        return;
      }
      add(frag, inline(line));
      if (index < lines.length - 1 && !/^\s*[-•]\s+|^>/.test(lines[index + 1] || "")) frag.appendChild(document.createTextNode("\n"));
    });
    return frag;
  }

  /* ── Tema ─────────────────────────────────────────────────────── */
  var darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function applyTheme() {
    var prefs = (state.data && state.data.prefs) || readLocalPrefs();
    var theme = prefs.theme || "auto";
    var dark = theme === "oscuro" || (theme === "auto" && darkQuery && darkQuery.matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    document.documentElement.setAttribute("data-accent", prefs.accent || "tinta");
    try {
      localStorage.setItem(KEY + ".look", JSON.stringify({ theme: theme, accent: prefs.accent || "tinta" }));
    } catch (e) {}
  }
  function readLocalPrefs() {
    try {
      return JSON.parse(localStorage.getItem(KEY + ".look") || "{}") || {};
    } catch (e) {
      return {};
    }
  }
  if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener("change", applyTheme);
  applyTheme();

  /* ── API ──────────────────────────────────────────────────────── */
  function saveSession(session) {
    state.session = session;
    try {
      if (session) localStorage.setItem(KEY, session);
      else localStorage.removeItem(KEY);
    } catch (e) {}
  }
  function api(path, options) {
    options = options || {};
    var headers = { Accept: "application/json" };
    if (state.session) headers.Authorization = "Bearer " + state.session;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch("/panel/api/" + path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      credentials: "omit",
    }).then(
      function (res) {
        setOnline(true);
        return res
          .json()
          .catch(function () {
            return { ok: false };
          })
          .then(function (data) {
            if (res.status === 401) {
              saveSession(null);
              renderGate("La sesión se cerró. Pide un acceso nuevo a Zaldo.");
              throw new Error("sin_sesion");
            }
            data.status = res.status;
            return data;
          });
      },
      function (error) {
        setOnline(false);
        throw error;
      },
    );
  }
  function setOnline(on) {
    if (state.online === on) return;
    state.online = on;
    var live = document.querySelector(".live");
    if (live) {
      live.classList.toggle("off", !on);
      live.lastChild.textContent = on ? "En vivo" : "Sin conexión";
    }
    if (!on) toast("Sin conexión. Reintento en un momento.");
  }

  /* ── Avisos ───────────────────────────────────────────────────── */
  var toastBox = null;
  function toast(text, kind) {
    if (!toastBox) {
      toastBox = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
      document.body.appendChild(toastBox);
    }
    var el = h("div", { class: "toast" + (kind ? " " + kind : "") }, kind === "money" ? icon("check", 18) : null, h("span", { text: text }));
    toastBox.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity .25s";
      el.style.opacity = "0";
      setTimeout(function () {
        el.remove();
      }, 260);
    }, kind === "money" ? 6000 : 3200);
  }
  function copy(text, done) {
    var ok = function () {
      toast(done || "Copiado");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, function () {
      fallbackCopy(text);
      ok();
    });
    else {
      fallbackCopy(text);
      ok();
    }
  }
  function fallbackCopy(text) {
    var area = h("textarea", { style: "position:fixed;opacity:0" });
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
    } catch (e) {}
    area.remove();
  }

  /* ── Acceso ───────────────────────────────────────────────────── */
  function boot() {
    var match = /(?:^|[#&])t=([A-Za-z0-9_\-.]+)/.exec(location.hash || "");
    if (match) {
      // #t=<token>&r=<sección>: el link puede abrir directo una sección.
      var go = /[#&]r=([a-z]+)/.exec(location.hash || "");
      history.replaceState(null, "", location.pathname + "#" + (go && (ROUTES.indexOf(go[1]) >= 0 || go[1] === "zaldo") ? go[1] : "inicio"));
      api("entrar", { method: "POST", body: { t: match[1] } })
        .then(function (res) {
          if (res.ok && res.session) {
            saveSession(res.session);
            start();
          } else if (res.status === 429) renderGate("Demasiados intentos. Espera unos minutos y pide un link nuevo.");
          else renderGate(readSession() ? null : "Ese link ya se usó o ya venció. Pide uno nuevo a Zaldo.", true);
        })
        .catch(function () {
          renderGate("No pude conectarme. Revisa tu internet y vuelve a abrir el link.");
        });
      return;
    }
    if (readSession()) start();
    else renderGate(null);
  }
  function readSession() {
    try {
      state.session = localStorage.getItem(KEY);
    } catch (e) {
      state.session = null;
    }
    return state.session;
  }

  function renderGate(message, tryOld) {
    if (tryOld && readSession()) {
      toast("Ese link ya se había usado: sigues con tu sesión.");
      start();
      return;
    }
    var app = clear(document.getElementById("app"));
    var wa = "https://wa.me/" + BOT + "?text=" + encodeURIComponent("mi panel");
    app.appendChild(
      h(
        "main",
        { class: "gate" },
        h(
          "div",
          { class: "gate-card" },
          h("img", { class: "cube", src: "/assets/zaldo-cube.png", alt: "Zaldo", width: 64, height: 64 }),
          h("h1", { text: "Tu panel de Zaldo" }),
          h("p", { text: "Tu negocio en grande: ventas, cobros, caja, clientes y tu agente a la mano." }),
          message ? h("div", { class: "banner warn", role: "alert" }, icon("alert"), h("div", { class: "grow" }, h("b", { text: message }))) : null,
          h(
            "ul",
            { class: "gate-points" },
            h("li", null, icon("lock"), "Entras con un link seguro que te manda Zaldo por WhatsApp."),
            h("li", null, icon("spark"), "Le preguntas o le pides lo que sea, como en el chat."),
            h("li", null, icon("gear"), "Lo acomodas a tu gusto: tarjetas, colores y modo oscuro."),
          ),
          h("a", { class: "btn lg block", href: wa, target: "_blank", rel: "noopener" }, icon("send"), "Pedir mi acceso por WhatsApp"),
          h("p", { class: "small", text: "Escríbele «mi panel» a Zaldo. El link dura 30 minutos y tu sesión queda abierta 30 días en este dispositivo." }),
        ),
      ),
    );
  }

  /* ── Carga y refresco ─────────────────────────────────────────── */
  var pollTimer = null;
  function start() {
    renderShell();
    renderSkeleton();
    Promise.all([load(), loadChat()]).then(function () {
      route();
    });
    clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      if (document.visibilityState === "visible") load(true);
    }, POLL_MS);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && Date.now() - state.lastLoad > 5000) load(true);
    });
    window.addEventListener("online", function () {
      load(true);
    });
  }

  function load(quiet) {
    return api("resumen")
      .then(function (data) {
        if (!data.ok) throw new Error("resumen");
        var before = state.data;
        var sign = signature(data);
        // Nada cambió: no se repinta (no se pierde el scroll ni el tooltip).
        if (before && quiet && sign === state.sign) {
          state.lastLoad = Date.now();
          return;
        }
        state.sign = sign;
        state.data = data;
        state.lastLoad = Date.now();
        applyTheme();
        if (before && quiet) announcePaid(before, data);
        syncPhoto();
        renderChrome();
        if (quiet) {
          if (!document.querySelector("dialog[open]") && !isTyping()) renderMain();
        } else renderMain();
      })
      .catch(function (error) {
        if (error && error.message === "sin_sesion") return;
        if (!state.data && !quiet) {
          var content = document.querySelector(".content");
          if (content)
            clear(content).appendChild(
              h("div", { class: "empty" }, h("b", { text: "No pude cargar tu panel" }), "Revisa tu conexión.", h("br"), h("button", { class: "btn", onclick: function () { load(); }, text: "Reintentar" })),
            );
        }
      });
  }
  function signature(data) {
    var copy = {};
    for (var k in data) if (k !== "now" && k !== "status") copy[k] = data[k];
    return JSON.stringify(copy);
  }
  /** La foto se pide aparte, con la sesión, y solo cuando cambió. */
  function syncPhoto() {
    var want = state.data && state.data.photo ? state.data.photo.v : null;
    if (want === state.photoV) return;
    state.photoV = want;
    if (!want) {
      setPhotoUrl(null);
      return;
    }
    fetch("/panel/api/foto?v=" + encodeURIComponent(want), { headers: { Authorization: "Bearer " + state.session }, cache: "no-store", credentials: "omit" })
      .then(function (res) {
        return res.ok ? res.blob() : null;
      })
      .then(function (blob) {
        setPhotoUrl(blob ? URL.createObjectURL(blob) : null);
      })
      .catch(function () {});
  }
  function setPhotoUrl(url) {
    if (state.photoUrl) URL.revokeObjectURL(state.photoUrl);
    state.photoUrl = url;
    renderChrome();
    if (state.route === "ajustes") renderMain();
  }
  /** La cara de quien usa el panel: su foto, o sus iniciales. */
  function meAvatar(cls) {
    var d = state.data || { me: {} };
    var name = d.me.name || d.me.business || "Z";
    if (state.photoUrl) return h("span", { class: "avatar photo " + (cls || "") }, h("img", { src: state.photoUrl, alt: "" }));
    return h("span", { class: "avatar " + (cls || ""), text: initials(name) });
  }
  function isTyping() {
    var el = document.activeElement;
    return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") && !!el.closest(".content");
  }

  /** Un cobro que acaba de caer: el aviso también llega aquí. */
  function announcePaid(before, after) {
    var old = {};
    before.charges.forEach(function (c) {
      old[c.id] = c.status;
    });
    after.charges.forEach(function (c) {
      if (c.status === "paid" && old[c.id] && old[c.id] !== "paid") toast("Ya cayó " + mxn(c.amountCents) + (c.payer && c.payer !== "ti" ? " de " + c.payer : ""), "money");
      if (c.status === "paid" && !old[c.id] && c.counter) toast("Pago en mostrador: " + mxn(c.amountCents), "money");
    });
  }

  /* ── Estructura ───────────────────────────────────────────────── */
  var NAV = [
    { id: "inicio", name: "Inicio", icon: "home" },
    { id: "cobros", name: "Cobros", icon: "list" },
    { id: "caja", name: "Caja", icon: "wallet" },
    { id: "clientes", name: "Clientes", icon: "users" },
    { id: "catalogo", name: "Catálogo", icon: "tag" },
    { id: "ajustes", name: "Ajustes", icon: "gear" },
  ];
  var els = {};

  function renderShell() {
    var app = clear(document.getElementById("app"));
    els.sideNav = h("nav", { "aria-label": "Secciones" });
    els.who = h("div", { class: "who-card" });
    els.side = h(
      "aside",
      { class: "side" },
      h("a", { class: "brand", href: "#inicio" }, h("img", { src: "/assets/zaldo-cube.png", alt: "" }), h("b", { text: "Zaldo" })),
      els.sideNav,
      h(
        "div",
        { class: "ask-card" },
        h("b", { text: "Pregúntale a Zaldo" }),
        h("p", { text: "Cobra, apunta o pide tu corte, como en WhatsApp." }),
        h("button", { class: "btn sm block", onclick: function () { openChat(); } }, icon("spark", 16), "Abrir chat"),
      ),
      els.who,
    );
    els.brandName = h("div", { class: "brand-name" });
    els.brandSub = h("div", { class: "brand-sub" });
    els.top = h(
      "header",
      { class: "top" },
      h("a", { class: "brand", href: "#inicio" }, h("img", { src: "/assets/zaldo-cube.png", alt: "" }), h("div", { class: "brand-text" }, els.brandName, els.brandSub)),
      h(
        "div",
        { class: "actions" },
        h("span", { class: "live" }, h("i"), h("span", { text: "En vivo" })),
        h("button", { class: "btn sm new", onclick: openCharge }, icon("plus", 16), "Nuevo cobro"),
        h("button", { class: "icon-btn open-chat", "aria-label": "Abrir chat con Zaldo", onclick: function () { openChat(); } }, icon("spark")),
        (els.me = h("a", { class: "me", href: "#ajustes", "aria-label": "Tu perfil y ajustes" })),
      ),
    );
    els.content = h("div", { class: "content", id: "contenido", tabindex: "-1" });
    els.main = h("main", { class: "main" }, els.top, els.content);
    els.nav = h("nav", { class: "nav", "aria-label": "Secciones" });
    buildChat();
    app.appendChild(h("div", { class: "app" }, els.side, els.main, els.chat, els.nav));
    renderNav();
  }

  function renderNav() {
    clear(els.sideNav);
    NAV.forEach(function (item) {
      els.sideNav.appendChild(h("a", { href: "#" + item.id, "aria-current": state.route === item.id ? "page" : null }, icon(item.icon), item.name));
    });
    clear(els.nav);
    var mobile = [NAV[0], NAV[1], { id: "zaldo", name: "Zaldo", icon: "spark", ask: true }, NAV[2], { id: "mas", name: "Más", icon: "more" }];
    mobile.forEach(function (item) {
      var current = state.route === item.id || (item.id === "mas" && ["clientes", "catalogo", "ajustes", "mas"].indexOf(state.route) >= 0);
      if (item.ask) {
        els.nav.appendChild(
          h("a", { href: "#zaldo", class: "ask", onclick: function (e) { e.preventDefault(); openChat(); } }, h("span", { class: "orb" }, icon("spark", 22)), "Zaldo"),
        );
      } else els.nav.appendChild(h("a", { href: "#" + item.id, "aria-current": current ? "page" : null }, icon(item.icon, 22), item.name));
    });
  }

  function renderChrome() {
    var d = state.data;
    if (!d) return;
    var title = d.me.business || (d.me.name ? "Hola, " + d.me.name : "Mi panel");
    els.brandName.textContent = title;
    els.brandSub.textContent = "Plan " + d.plan.name + (d.bank && d.bank.status === "ACTIVE" ? " · cuenta •••• " + d.bank.last4 : "");
    clear(els.who).appendChild(meAvatar());
    clear(els.me).appendChild(meAvatar("sm"));
    els.who.appendChild(h("div", { class: "body" }, h("b", { text: d.me.name || "Tu negocio" }), h("span", { text: d.me.phone ? phoneText(d.me.phone) : "Plan " + d.plan.name })));
    document.title = (d.me.business ? d.me.business + " · " : "") + "Panel Zaldo";
  }

  function renderSkeleton() {
    var c = clear(els.content);
    c.appendChild(h("div", { class: "skel", style: "height:34px;width:60%;margin:6px 0 18px" }));
    var grid = h("div", { class: "grid" });
    for (var i = 0; i < 4; i++) grid.appendChild(h("div", { class: "card" }, h("div", { class: "skel", style: "height:16px;width:40%;margin-bottom:14px" }), h("div", { class: "skel", style: "height:" + (i ? 90 : 120) + "px" })));
    c.appendChild(grid);
  }

  /* ── Rutas ────────────────────────────────────────────────────── */
  function route() {
    var id = (location.hash || "#inicio").slice(1).split("?")[0];
    if (id === "zaldo") {
      history.replaceState(null, "", "#" + state.route);
      openChat();
      return;
    }
    if (ROUTES.indexOf(id) < 0) id = "inicio";
    var changed = id !== state.route;
    state.route = id;
    if (changed) state.editing = false;
    renderNav();
    renderMain();
    if (changed) {
      window.scrollTo(0, 0);
      els.content.focus({ preventScroll: true });
    }
  }
  window.addEventListener("hashchange", route);

  function renderMain() {
    if (!state.data || !els.content) return;
    var c = clear(els.content);
    var view = { inicio: viewHome, cobros: viewCharges, caja: viewCaja, clientes: viewClients, catalogo: viewCatalog, ajustes: viewSettings, mas: viewMore }[state.route] || viewHome;
    view(c, state.data);
  }

  function pageHead(title, sub, tools) {
    return h("div", { class: "page-head" }, h("div", null, h("h1", { text: title }), sub ? h("p", { text: sub }) : null), tools ? h("div", { class: "tools" }, tools) : null);
  }
  function card(title, more, body, extra) {
    return h(
      "section",
      { class: "card" + (extra && extra.cls ? " " + extra.cls : "") },
      title ? h("div", { class: "card-head" }, h("h2", { text: title }), more || null) : null,
      body,
    );
  }
  function moreLink(text, href) {
    return h("a", { class: "more", href: href }, text + " ›");
  }

  /* ── Inicio ───────────────────────────────────────────────────── */
  function viewHome(c, d) {
    var hour = Number(new Intl.DateTimeFormat("es-MX", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date()));
    var hello = hour < 12 ? "Buenos días" : hour < 19 ? "Buenas tardes" : "Buenas noches";
    c.appendChild(
      h(
        "div",
        { class: "page-head hello" },
        h("div", null, h("h1", { text: hello + (d.me.name ? ", " + d.me.name.split(" ")[0] : "") }), h("p", { text: upperFirst(fmtDayLong.format(new Date())) })),
        h(
          "div",
          { class: "tools" },
          h(
            "button",
            { class: "btn sm " + (state.editing ? "" : "ghost"), "aria-pressed": state.editing ? "true" : "false", onclick: function () { state.editing = !state.editing; renderMain(); } },
            icon(state.editing ? "check" : "edit", 16),
            state.editing ? "Listo" : "Personalizar",
          ),
        ),
      ),
    );
    banners(c, d);
    c.appendChild(
      h(
        "div",
        { class: "quick" },
        h("button", { class: "btn", onclick: openCharge }, icon("plus", 18), "Cobrar"),
        h("button", { class: "btn soft", onclick: function () { openNote(); } }, icon("note", 18), "Apuntar"),
      ),
    );
    if (state.editing) {
      c.appendChild(
        h("div", { class: "edit-bar" }, h("span", null, "Mueve las tarjetas con las flechas y oculta las que no uses."), h("button", { class: "link", onclick: resetWidgets, text: "Restablecer" })),
      );
    }
    var grid = h("div", { class: "grid" + (state.editing ? " editing" : "") });
    var widgets = d.prefs.widgets;
    widgets.forEach(function (w, index) {
      if (!w.on && !state.editing) return;
      var build = WIDGETS[w.id];
      if (!build) return;
      var el = build(d);
      if (!el) return;
      el.classList.add("w-" + w.id);
      if (!w.on) el.classList.add("off");
      if (state.editing) {
        el.appendChild(
          h(
            "div",
            { class: "editbar" },
            h("button", { class: "icon-btn sm", "aria-label": "Subir " + WIDGET_NAMES[w.id], disabled: index === 0, onclick: function () { moveWidget(index, -1); } }, icon("up", 16)),
            h("button", { class: "icon-btn sm", "aria-label": "Bajar " + WIDGET_NAMES[w.id], disabled: index === widgets.length - 1, onclick: function () { moveWidget(index, 1); } }, icon("down", 16)),
            h("button", { class: "icon-btn sm", "aria-label": (w.on ? "Ocultar " : "Mostrar ") + WIDGET_NAMES[w.id], onclick: function () { toggleWidget(index); } }, icon(w.on ? "eye" : "eyeoff", 16)),
          ),
        );
      }
      grid.appendChild(el);
    });
    c.appendChild(grid);
  }

  function banners(c, d) {
    if (!d.bank || d.bank.status === "ERROR") {
      c.appendChild(
        h(
          "div",
          { class: "banner warn" },
          icon("bank"),
          h(
            "div",
            { class: "grow" },
            h("b", { text: d.bank ? "Banxico no pudo activar tu cuenta" : "Registra tu cuenta para cobrar de verdad" }),
            h("p", { text: d.testMaxCents ? "Mientras, tus cobros son de prueba (hasta " + mxn(d.testMaxCents) + ")." : "Así cada cobro cae directo en tu banco." }),
            h("button", { class: "btn sm", onclick: registerAccount }, "Registrar mi cuenta"),
          ),
        ),
      );
    } else if (d.bank.status !== "ACTIVE") {
      c.appendChild(
        h("div", { class: "banner info" }, icon("bank"), h("div", { class: "grow" }, h("b", { text: "Tu cuenta •••• " + d.bank.last4 + " se está activando" }), h("p", { style: "margin-bottom:0", text: "Banxico tarda hasta 5 días hábiles. Te avisamos por WhatsApp." }))),
      );
    }
  }

  var WIDGETS = {
    hoy: function (d) {
      var today = d.caja.hoy;
      var yesterday = d.caja.ayer;
      var delta = null;
      if (yesterday.soldCents > 0) {
        var pct = Math.round(((today.soldCents - yesterday.soldCents) / yesterday.soldCents) * 100);
        delta = h("span", { class: "delta" }, icon(pct >= 0 ? "arrowUp" : "arrowDown", 13), (pct >= 0 ? "+" : "") + pct + "% vs ayer");
      }
      return card(
        null,
        null,
        h(
          "div",
          { class: "kpis" },
          h("div", { class: "kpi hero" }, h("div", { class: "label", text: "Vendido hoy" }), h("div", { class: "value num", text: mxn(today.soldCents) }), h("div", { class: "foot" }, delta || (today.cashCents ? "incluye " + mxn(today.cashCents) + " en efectivo" : "CoDi y efectivo"))),
          kpi("Cobros pagados", String(today.codiCount), today.codiCount ? "ticket promedio " + mxnShort(today.averageCents) : "hoy"),
          kpi("Por cobrar", mxn(d.pending.cents), d.pending.count + (d.pending.count === 1 ? " cobro esperando" : " cobros esperando")),
        ),
      );
    },
    meta: function (d) {
      var sold = d.caja.hoy.soldCents;
      if (!d.goalCents) {
        return card("Meta del día", null, h("div", { class: "empty" }, h("b", { text: "Ponte una meta diaria" }), "Ve cuánto te falta cada día.", h("br"), h("a", { class: "btn sm ghost", href: "#ajustes" }, "Poner meta")));
      }
      var pct = Math.min(100, Math.round((sold / d.goalCents) * 100));
      var left = d.goalCents - sold;
      return card(
        "Meta del día",
        null,
        h(
          "div",
          null,
          h("div", { class: "goal-top" }, h("span", { class: "big num", text: pct + "%" }), h("span", { class: "of num", text: mxn(sold) + " de " + mxn(d.goalCents) })),
          h("div", { class: "progress", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct, "aria-label": "Meta del día" }, h("i", { style: "width:" + pct + "%" })),
          h("p", { class: "small muted", style: "margin:10px 0 0", text: left <= 0 ? "¡Meta cumplida! 🎉" : "Te faltan " + mxn(left) }),
        ),
      );
    },
    ventas: function (d) {
      var total = d.series.reduce(function (t, x) { return t + x.cents; }, 0);
      var best = d.series.reduce(function (b, x) { return x.cents > b.cents ? x : b; }, d.series[0]);
      return card(
        "Ventas por día · últimos 14 días",
        moreLink("Caja", "#caja"),
        h(
          "div",
          null,
          h(
            "div",
            { class: "chart-sum" },
            h("div", null, h("b", { text: mxn(total) }), "en 14 días"),
            h("div", null, h("b", { text: mxn(Math.round(total / 14)) }), "promedio diario"),
            best && best.cents ? h("div", null, h("b", { text: mxnShort(best.cents) }), "mejor día, " + fmtDay.format(new Date(best.start + 6 * 36e5))) : null,
          ),
          barChart(d.series),
        ),
      );
    },
    atajos: function () {
      return card(
        "Pregúntale a Zaldo",
        null,
        h(
          "div",
          { class: "stack" },
          h("p", { class: "small muted", style: "margin:0", text: "Lo mismo que en WhatsApp: cobra, apunta, pide tu corte o pregúntale lo que sea." }),
          h(
            "div",
            { class: "chips", style: "flex-wrap:wrap" },
            SUGGEST.map(function (text) {
              return h("button", { class: "chip", onclick: function () { openChat(text); } }, text);
            }),
          ),
        ),
      );
    },
    recientes: function (d) {
      var list = d.charges.filter(function (c) { return c.status !== "awaiting_confirm"; }).slice(0, 6);
      return card("Cobros recientes", moreLink("Ver todos", "#cobros"), list.length ? h("div", { class: "list" }, list.map(chargeRow)) : emptyCharges());
    },
    porcobrar: function (d) {
      var pending = d.charges.filter(function (c) { return c.status === "pending" && !c.reusable; }).slice(0, 5);
      var fiado = d.debts.fiado.slice(0, 5);
      var body = h("div", null);
      if (!pending.length && !fiado.length && !d.debts.debo.length) {
        body.appendChild(h("div", { class: "empty" }, h("b", { text: "Nadie te debe" }), "Todo al corriente."));
      }
      if (pending.length) body.appendChild(h("div", { class: "list" }, pending.map(chargeRow)));
      if (fiado.length) {
        body.appendChild(h("div", { class: "day-label" }, h("span", { text: "Fiado" }), h("span", { class: "num", text: mxn(sumOf(d.debts.fiado)) })));
        body.appendChild(h("div", { class: "list" }, fiado.map(debtRow)));
      }
      if (d.debts.debo.length) {
        body.appendChild(h("div", { class: "day-label" }, h("span", { text: "Tú debes" }), h("span", { class: "num", text: mxn(sumOf(d.debts.debo)) })));
        body.appendChild(h("div", { class: "list" }, d.debts.debo.slice(0, 3).map(debtRow)));
      }
      return card("Por cobrar y fiado", null, body);
    },
    gastos: function (d) {
      var month = d.caja.mes;
      if (!month.expenses.length) {
        return card("Gastos de " + month.label, null, h("div", { class: "empty" }, h("b", { text: "Sin gastos apuntados" }), "Apúntalos y ve cuánto te queda.", h("br"), h("button", { class: "btn sm ghost", onclick: function () { openNote("gasto"); } }, "Apuntar gasto")));
      }
      return card(
        "Gastos de " + month.label,
        moreLink("Caja", "#caja"),
        h(
          "div",
          { class: "stack" },
          h("div", { class: "chart-sum" }, h("div", null, h("b", { text: mxn(month.spentCents) }), "gastado"), h("div", null, h("b", { text: mxn(month.leftCents) }), "te queda")),
          hbars(month.expenses.slice(0, 5).map(function (e) { return { label: e.category, cents: e.cents }; })),
        ),
      );
    },
    clientes: function (d) {
      var top = d.clients.filter(function (c) { return c.cents > 0; }).slice(0, 5);
      return card("Mejores clientes", moreLink("Todos", "#clientes"), top.length ? h("div", { class: "list" }, top.map(clientRow)) : h("div", { class: "empty" }, h("b", { text: "Aún no hay clientes" }), "Aparecen en cuanto te paguen."));
    },
    recurrentes: function (d) {
      var list = d.recurrings.slice(0, 5);
      return card(
        "Cobros recurrentes",
        null,
        list.length ? h("div", { class: "list" }, list.map(recurringRow)) : h("div", { class: "empty" }, h("b", { text: "Sin cobros recurrentes" }), "Cobra la renta, la mensualidad o la clase cada periodo, solo.", h("br"), h("button", { class: "btn sm ghost", onclick: function () { openChat("Quiero hacer un cobro recurrente"); } }, "Crear uno")),
      );
    },
    plan: function (d) {
      var p = d.plan;
      var pct = p.quota ? Math.min(100, Math.round((p.used / p.quota) * 100)) : 0;
      return card(
        "Mi plan",
        h("a", { class: "more", href: "#ajustes" }, "Cambiar ›"),
        h(
          "div",
          { class: "stack" },
          h("div", { class: "goal-top" }, h("span", { class: "plan-name", text: p.name }), h("span", { class: "of", text: p.priceCents ? mxn(p.priceCents) + "/mes" : "Gratis" })),
          p.quota
            ? [h("div", { class: "progress", role: "progressbar", "aria-valuenow": pct, "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Cobros del mes" }, h("i", { style: "width:" + pct + "%" })), h("p", { class: "small muted", style: "margin:0", text: p.used.toLocaleString("es-MX") + " de " + p.quota.toLocaleString("es-MX") + " cobros pagados este mes" })]
            : h("p", { class: "small muted", style: "margin:0", text: p.used.toLocaleString("es-MX") + " cobros pagados este mes, sin tope" }),
        ),
      );
    },
    mostrador: function (d) {
      if (!d.counterLink) {
        return card("Página de mostrador", null, h("div", { class: "empty" }, h("b", { text: "Tu link para el NFC y tus redes" }), "Se activa con tu cuenta registrada: quien la abre te paga directo.", h("br"), h("a", { class: "btn sm ghost", href: "/p/demo", target: "_blank", rel: "noopener" }, "Ver ejemplo")));
      }
      return card("Página de mostrador", null, h("div", null, h("p", { class: "small muted", style: "margin:0", text: "Quien la abre escribe cuánto te paga y le llega la solicitud CoDi." }), linkBox(d.counterLink)));
    },
  };

  function kpi(label, value, foot) {
    return h("div", { class: "kpi" }, h("div", { class: "label", text: label }), h("div", { class: "value num", text: value }), foot ? h("div", { class: "foot", text: foot }) : null);
  }
  function sumOf(list) {
    return list.reduce(function (t, x) { return t + x.cents; }, 0);
  }
  function linkBox(url) {
    var actions = [h("button", { class: "icon-btn sm", "aria-label": "Copiar link", onclick: function () { copy(url, "Link copiado"); } }, icon("copy", 16))];
    if (navigator.share) actions.push(h("button", { class: "icon-btn sm", "aria-label": "Compartir link", onclick: function () { navigator.share({ url: url, title: "Págame con CoDi" }).catch(function () {}); } }, icon("share", 16)));
    return h("div", { class: "linkbox" }, h("code", { text: url.replace(/^https:\/\//, "") }), actions);
  }
  function emptyCharges() {
    return h("div", { class: "empty" }, h("b", { text: "Todavía no hay cobros" }), "Haz el primero: te llega a ti mismo si quieres probar.", h("br"), h("button", { class: "btn sm", onclick: openCharge }, icon("plus", 16), "Nuevo cobro"));
  }

  function moveWidget(index, step) {
    var list = state.data.prefs.widgets.slice();
    var to = index + step;
    if (to < 0 || to >= list.length) return;
    var item = list.splice(index, 1)[0];
    list.splice(to, 0, item);
    savePrefs({ widgets: list });
  }
  function toggleWidget(index) {
    var list = state.data.prefs.widgets.map(function (w, i) { return i === index ? { id: w.id, on: !w.on } : w; });
    savePrefs({ widgets: list });
  }
  function resetWidgets() {
    savePrefs({ widgets: Object.keys(WIDGET_NAMES).map(function (id) { return { id: id, on: true }; }) });
  }

  var prefTimer = null;
  function savePrefs(patch) {
    var prefs = state.data.prefs;
    for (var k in patch) prefs[k] = patch[k];
    applyTheme();
    renderMain();
    clearTimeout(prefTimer);
    prefTimer = setTimeout(function () {
      api("ajustes", { method: "POST", body: { prefs: prefs } }).then(function (res) {
        if (res.ok) {
          state.data.prefs = res.prefs;
          toast("Guardado");
        } else toast("No se pudo guardar");
      }, function () {});
    }, 450);
  }

  /* ── Gráfica de barras: una serie, sin leyenda, con tooltip ───── */
  function barChart(series) {
    var W = 640;
    var H = 160;
    var top = 8;
    var bottom = 2;
    var left = 0;
    var max = Math.max.apply(null, series.map(function (x) { return x.cents; }).concat([1]));
    var nice = niceMax(max);
    var plotH = H - top - bottom;
    var step = (W - left) / series.length;
    var bw = Math.max(6, Math.min(28, step * 0.56));
    var svg = s("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img", "aria-label": "Ventas por día de los últimos 14 días" });
    [0.5, 1].forEach(function (f) {
      var y = top + plotH * (1 - f);
      svg.appendChild(s("line", { class: "grid-line", x1: 0, x2: W, y1: y, y2: y }));
    });
    svg.appendChild(s("line", { class: "grid-line", x1: 0, x2: W, y1: top + plotH, y2: top + plotH }));
    var wrap = h("div", { class: "chart" });
    var axis = h("div", { class: "chart-axis", "aria-hidden": "true", style: "grid-template-columns:repeat(" + series.length + ",minmax(0,1fr))" });
    var tip = h("div", { class: "tip", hidden: true });
    var bars = [];
    series.forEach(function (x, i) {
      var cx = left + step * i + step / 2;
      var bh = x.cents ? Math.max(3, (x.cents / nice) * plotH) : 0;
      var y = top + plotH - bh;
      var r = Math.min(4, bw / 2, bh);
      var x0 = cx - bw / 2;
      var path = bh
        ? "M" + x0 + "," + (top + plotH) + "V" + (y + r) + "Q" + x0 + "," + y + " " + (x0 + r) + "," + y + "H" + (x0 + bw - r) + "Q" + (x0 + bw) + "," + y + " " + (x0 + bw) + "," + (y + r) + "V" + (top + plotH) + "Z"
        : "";
      var bar = s("path", { class: "bar" + (i === series.length - 1 ? " today" : ""), d: path });
      bars.push(bar);
      svg.appendChild(bar);
      var date = new Date(x.start + 6 * 36e5);
      // Las fechas van en HTML debajo: dentro del SVG escalado se verían diminutas en el celular.
      axis.appendChild(h("span", { text: i === series.length - 1 ? "Hoy" : (series.length - 1 - i) % 2 === 0 ? String(Number(fmtKey.format(date).slice(8))) : "" }));
      var hit = s("rect", { class: "hit", x: left + step * i, y: 0, width: step, height: H, tabindex: 0, role: "button", "aria-label": fmtDay.format(date) + ": " + mxn(x.cents) });
      var show = function () {
        wrap.classList.add("hovering");
        bars.forEach(function (b, j) { b.classList.toggle("on", j === i); });
        clear(tip);
        tip.appendChild(h("b", { text: mxn(x.cents) }));
        tip.appendChild(document.createTextNode(fmtWeek.format(date).toUpperCase() + " " + fmtDay.format(date) + " · " + x.count + (x.count === 1 ? " venta" : " ventas")));
        tip.hidden = false;
        var rect = svg.getBoundingClientRect();
        var px = (cx / W) * rect.width;
        tip.style.left = Math.max(70, Math.min(rect.width - 70, px)) + "px";
        tip.style.top = (y / H) * rect.height + "px";
      };
      var hide = function () {
        wrap.classList.remove("hovering");
        tip.hidden = true;
      };
      hit.addEventListener("mouseenter", show);
      hit.addEventListener("focus", show);
      hit.addEventListener("click", show);
      hit.addEventListener("mouseleave", hide);
      hit.addEventListener("blur", hide);
      svg.appendChild(hit);
    });
    wrap.appendChild(svg);
    wrap.appendChild(axis);
    wrap.appendChild(tip);
    return wrap;
  }
  function niceMax(value) {
    var exp = Math.pow(10, Math.floor(Math.log10(value)));
    var f = value / exp;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
  }
  function hbars(rows) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.cents; }).concat([1]));
    return h(
      "div",
      { class: "hbars" },
      rows.map(function (r) {
        return h(
          "div",
          { class: "hbar" },
          h("div", { class: "meta" }, h("span", { text: r.label }), h("b", { text: mxn(r.cents) })),
          h("div", { class: "track" }, h("i", { style: "width:" + Math.max(2, Math.round((r.cents / max) * 100)) + "%" })),
        );
      }),
    );
  }

  /* ── Renglones ────────────────────────────────────────────────── */
  function payerName(c) {
    if (c.counter) return "Mostrador · " + phoneText(c.phone);
    if (c.reusable) return "QR fijo";
    if (!c.payer || c.payer === "quien pague") return "Quien pague";
    if (c.payer === "ti") return "Tú";
    return c.payer;
  }
  function chargeRow(c) {
    var name = payerName(c);
    var concept = c.items && c.items.length ? c.items.map(function (i) { return i.qty + " " + i.name; }).join(", ") : c.concept;
    var dead = c.status === "expired" || c.status === "cancelled" || c.status === "failed";
    return h(
      "button",
      { class: "item", onclick: function () { openChargeDetail(c); }, "aria-label": name + ", " + mxn(c.amountCents) + ", " + STATUS[c.status] },
      h("div", { class: "avatar " + (c.status === "paid" ? "paid" : c.status === "pending" ? "pending" : ""), text: initials(name) }),
      h("div", { class: "body" }, h("div", { class: "title", text: name }), h("div", { class: "sub", text: [concept, when(c.paidAt || c.createdAt)].filter(Boolean).join(" · ") })),
      h("div", { class: "end" }, h("div", { class: "amount" + (dead ? " dim" : ""), text: c.openAmount && !c.amountCents ? "Abierto" : mxn(c.amountCents) }), h("span", { class: "pill " + c.status, text: STATUS[c.status] || c.status })),
    );
  }
  function debtRow(x) {
    return h(
      "div",
      { class: "item" },
      h("div", { class: "avatar", text: initials(x.who) }),
      h("div", { class: "body" }, h("div", { class: "title", text: x.who }), h("div", { class: "sub", text: x.count + (x.count === 1 ? " apunte" : " apuntes") })),
      h("div", { class: "end" }, h("div", { class: "amount", text: mxn(x.cents) })),
    );
  }
  function clientRow(x) {
    return h(
      "button",
      { class: "item", onclick: function () { openClient(x); } },
      h("div", { class: "avatar", text: initials(x.name) }),
      h("div", { class: "body" }, h("div", { class: "title", text: x.name }), h("div", { class: "sub", text: [x.phone ? phoneText(x.phone) : null, x.count ? x.count + (x.count === 1 ? " pago" : " pagos") : "sin pagos aún", x.lastAt ? "último " + when(x.lastAt) : null].filter(Boolean).join(" · ") })),
      h("div", { class: "end" }, h("div", { class: "amount", text: x.cents ? mxn(x.cents) : "—" })),
    );
  }
  function recurringRow(x) {
    return h(
      "div",
      { class: "item" },
      h("div", { class: "avatar" }, icon("repeat", 18)),
      h("div", { class: "body" }, h("div", { class: "title", text: x.payer + " · " + x.concept }), h("div", { class: "sub", text: FREQ[x.every] + (x.active ? " · siguiente " + fmtDay.format(new Date(x.nextAt)) : " · en pausa") })),
      h("div", { class: "end" }, h("div", { class: "amount", text: mxn(x.amountCents) }), x.active ? null : h("span", { class: "pill", text: "Pausado" })),
    );
  }

  /* ── Cobros ───────────────────────────────────────────────────── */
  var FILTERS = [
    { id: "todos", name: "Todos" },
    { id: "paid", name: "Pagados" },
    { id: "pending", name: "Esperando" },
    { id: "expired", name: "Vencidos" },
    { id: "cancelled", name: "Cancelados" },
  ];
  function viewCharges(c, d) {
    c.appendChild(
      pageHead("Cobros", "Todo lo que has cobrado con Zaldo.", [
        h("button", { class: "btn sm ghost", onclick: exportCsv, "aria-label": "Descargar CSV" }, icon("download", 16), h("span", { text: "CSV" })),
        h("button", { class: "btn sm", onclick: openCharge }, icon("plus", 16), "Nuevo"),
      ]),
    );
    var list = h("div");
    var totals = h("div", { class: "totals" });
    var search = h("input", {
      class: "input",
      type: "search",
      placeholder: "Busca por nombre, concepto o monto",
      "aria-label": "Buscar cobros",
      value: state.cobros.q,
      oninput: function (e) {
        state.cobros.q = e.target.value;
        state.cobros.limit = 60;
        paint();
      },
    });
    var chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar por estado" });
    function paintChips() {
      clear(chips);
      FILTERS.forEach(function (f) {
        chips.appendChild(
          h("button", { class: "chip", "aria-pressed": state.cobros.status === f.id ? "true" : "false", onclick: function () { state.cobros.status = f.id; state.cobros.limit = 60; paintChips(); paint(); } }, f.name),
        );
      });
    }
    function paint() {
      var q = fold(state.cobros.q.trim());
      var rows = d.charges.filter(function (x) {
        if (x.status === "awaiting_confirm") return false;
        if (state.cobros.status !== "todos" && x.status !== state.cobros.status) return false;
        if (!q) return true;
        return fold([payerName(x), x.concept, x.phone, pesosText(x.amountCents), mxn(x.amountCents)].join(" ")).indexOf(q) >= 0;
      });
      var paid = rows.filter(function (x) { return x.status === "paid"; });
      clear(totals);
      add(totals, [h("span", null, h("b", { text: String(rows.length) }), rows.length === 1 ? " cobro" : " cobros"), "·", h("span", null, h("b", { text: mxn(sumOf(paid.map(function (x) { return { cents: x.amountCents }; }))) }), " pagado")]);
      clear(list);
      if (!d.charges.length) {
        list.appendChild(card(null, null, emptyCharges()));
        return;
      }
      if (!rows.length) {
        list.appendChild(card(null, null, h("div", { class: "empty" }, h("b", { text: "Sin resultados" }), "Prueba con otra búsqueda o filtro.")));
        return;
      }
      var box = h("div", { class: "list" });
      var lastDay = "";
      rows.slice(0, state.cobros.limit).forEach(function (x) {
        var key = dayKey(x.createdAt);
        if (key !== lastDay) {
          lastDay = key;
          var daySum = rows.filter(function (y) { return y.status === "paid" && dayKey(y.createdAt) === key; }).reduce(function (t, y) { return t + y.amountCents; }, 0);
          box.appendChild(h("div", { class: "day-label" }, h("span", { text: dayName(x.createdAt) }), daySum ? h("span", { class: "num", text: mxn(daySum) }) : null));
        }
        box.appendChild(chargeRow(x));
      });
      var wrap = card(null, null, box);
      list.appendChild(wrap);
      if (rows.length > state.cobros.limit) {
        list.appendChild(h("div", { style: "text-align:center;margin-top:14px" }, h("button", { class: "btn ghost", onclick: function () { state.cobros.limit += 60; paint(); } }, "Ver más")));
      }
    }
    c.appendChild(h("div", { class: "toolbar" }, h("div", { class: "search" }, icon("search", 18), search), chips));
    c.appendChild(totals);
    c.appendChild(list);
    paintChips();
    paint();
  }

  function exportCsv() {
    var rows = [["Fecha", "Quién", "Celular", "Concepto", "Monto", "Propina", "Método", "Estado", "Pagado"]];
    state.data.charges.forEach(function (c) {
      if (c.status === "awaiting_confirm") return;
      rows.push([
        new Date(c.createdAt).toLocaleString("es-MX", { timeZone: TZ }),
        payerName(c),
        c.phone || "",
        c.concept,
        pesosText(c.amountCents),
        c.tipCents ? pesosText(c.tipCents) : "",
        METHOD[c.method] || c.method,
        STATUS[c.status] || c.status,
        c.paidAt ? new Date(c.paidAt).toLocaleString("es-MX", { timeZone: TZ }) : "",
      ]);
    });
    var csv = rows
      .map(function (r) {
        return r
          .map(function (v) {
            var t = String(v);
            if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // que Excel no lo lea como fórmula
            return '"' + t.replace(/"/g, '""') + '"';
          })
          .join(",");
      })
      .join("\r\n");
    var blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    var a = h("a", { href: URL.createObjectURL(blob), download: "zaldo-cobros-" + dayKey(Date.now()) + ".csv" });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 500);
  }

  /* ── Caja ─────────────────────────────────────────────────────── */
  function viewCaja(c, d) {
    var k = d.caja[state.period];
    c.appendChild(pageHead("Caja", "Tu corte, en números. Una venta cuenta cuando el banco confirma el pago.", [h("button", { class: "btn sm", onclick: function () { openNote(); } }, icon("note", 16), "Apuntar")]));
    var seg = h("div", { class: "seg", role: "group", "aria-label": "Periodo", style: "margin-bottom:14px" });
    PERIODS.forEach(function (p) {
      seg.appendChild(h("button", { "aria-pressed": state.period === p.id ? "true" : "false", onclick: function () { state.period = p.id; renderMain(); } }, p.name));
    });
    c.appendChild(seg);
    c.appendChild(
      card(
        null,
        null,
        h(
          "div",
          { class: "kpis" },
          h("div", { class: "kpi hero" }, h("div", { class: "label", text: "Total vendido · " + k.label }), h("div", { class: "value num", text: mxn(k.soldCents) }), h("div", { class: "foot", text: k.spentCents ? "te queda " + mxn(k.leftCents) + " después de gastos" : "CoDi y efectivo" })),
          kpi("Ventas CoDi", mxn(k.codiCents), k.codiCount + (k.codiCount === 1 ? " cobro" : " cobros") + (k.codiCount ? " · promedio " + mxnShort(k.averageCents) : "")),
          kpi("Efectivo y otros", mxn(k.cashCents), "apuntado"),
        ),
      ),
    );
    var grid = h("div", { class: "grid", style: "margin-top:14px" });
    grid.appendChild(card("Gastos", h("button", { class: "more", onclick: function () { openNote("gasto"); } }, "+ Apuntar"), k.expenses.length ? h("div", { class: "stack" }, h("div", { class: "chart-sum" }, h("div", null, h("b", { text: mxn(k.spentCents) }), "gastado"), h("div", null, h("b", { text: mxn(k.leftCents) }), "te queda")), hbars(k.expenses.map(function (e) { return { label: e.category, cents: e.cents }; }))) : h("div", { class: "empty", text: "Sin gastos en este periodo." })));
    grid.appendChild(card("Lo más vendido", null, k.top.length ? h("div", { class: "list" }, k.top.map(function (t, i) { return h("div", { class: "item" }, h("div", { class: "avatar", text: String(i + 1) }), h("div", { class: "body" }, h("div", { class: "title", text: t.name }), h("div", { class: "sub", text: "×" + t.qty })), h("div", { class: "end" }, h("div", { class: "amount", text: mxn(t.cents) }))); })) : h("div", { class: "empty", text: "Aún no hay ventas en este periodo." })));
    if (k.byMethod.length) grid.appendChild(card("Cómo te pagaron", null, hbars(k.byMethod.map(function (m) { return { label: METHOD[m.method] || m.method, cents: m.cents }; }))));
    var extra = [];
    if (k.tipsCents) extra.push(kpi("Propinas", mxn(k.tipsCents), "aparte de lo vendido"));
    if (k.expired) extra.push(kpi("Vencidos", String(k.expired), "sin pagar"));
    if (extra.length) grid.appendChild(card("Además", null, h("div", { class: "kpis" }, extra)));
    grid.appendChild(card("Fiado · te deben", h("button", { class: "more", onclick: function () { openNote("deuda"); } }, "+ Apuntar"), d.debts.fiado.length ? h("div", { class: "list" }, d.debts.fiado.map(debtRow)) : h("div", { class: "empty", text: "Nadie te debe." })));
    grid.appendChild(card("Tú debes", h("button", { class: "more", onclick: function () { openNote("debo"); } }, "+ Apuntar"), d.debts.debo.length ? h("div", { class: "list" }, d.debts.debo.map(debtRow)) : h("div", { class: "empty", text: "No debes nada." })));
    c.appendChild(grid);
    c.appendChild(h("div", { style: "margin-top:14px;text-align:center" }, h("button", { class: "btn ghost", onclick: function () { openChat("Corte de " + (PERIODS.filter(function (p) { return p.id === state.period; })[0].name.toLowerCase())); } }, icon("spark", 16), "Pedirle el corte a Zaldo")));
  }

  /* ── Clientes ─────────────────────────────────────────────────── */
  function viewClients(c, d) {
    c.appendChild(pageHead("Clientes", "Quién te paga, cuánto y cuándo.", [h("button", { class: "btn sm", onclick: openCharge }, icon("plus", 16), "Cobrar")]));
    var list = h("div");
    var search = h("input", {
      class: "input",
      type: "search",
      placeholder: "Busca un cliente",
      "aria-label": "Buscar clientes",
      value: state.clientesQ,
      oninput: function (e) {
        state.clientesQ = e.target.value;
        paint();
      },
    });
    function paint() {
      var q = fold(state.clientesQ.trim());
      var rows = d.clients.filter(function (x) { return !q || fold(x.name + " " + (x.phone || "")).indexOf(q) >= 0; });
      clear(list);
      list.appendChild(card(null, null, rows.length ? h("div", { class: "list" }, rows.map(clientRow)) : h("div", { class: "empty" }, h("b", { text: d.clients.length ? "Sin resultados" : "Aún no hay clientes" }), d.clients.length ? "Prueba con otro nombre." : "Aparecen en cuanto alguien te pague.")));
    }
    c.appendChild(h("div", { class: "toolbar" }, h("div", { class: "search" }, icon("search", 18), search)));
    c.appendChild(list);
    paint();
    var side = h("div", { class: "grid", style: "margin-top:14px" });
    side.appendChild(WIDGETS.recurrentes(d));
    side.appendChild(card("Fiado · te deben", null, d.debts.fiado.length ? h("div", { class: "list" }, d.debts.fiado.map(debtRow)) : h("div", { class: "empty", text: "Nadie te debe." })));
    c.appendChild(side);
  }

  /* ── Catálogo ─────────────────────────────────────────────────── */
  function viewCatalog(c, d) {
    c.appendChild(pageHead("Catálogo", "Tus productos y precios. Cóbralos por nombre: «cóbrale 2 cortes a Ana».", [h("button", { class: "btn sm", onclick: function () { openProduct(); } }, icon("plus", 16), "Agregar")]));
    if (!d.products.length) {
      c.appendChild(card(null, null, h("div", { class: "empty" }, h("b", { text: "Tu catálogo está vacío" }), "Agrega lo que vendes y Zaldo arma el ticket solo.", h("br"), h("button", { class: "btn sm", onclick: function () { openProduct(); } }, icon("plus", 16), "Agregar producto"))));
      return;
    }
    c.appendChild(
      card(
        null,
        null,
        h(
          "div",
          { class: "list" },
          d.products.map(function (p) {
            return h(
              "button",
              { class: "item", onclick: function () { openProduct(p); } },
              h("div", { class: "avatar" }, icon("tag", 18)),
              h("div", { class: "body" }, h("div", { class: "title", text: p.name })),
              h("div", { class: "end" }, h("div", { class: "amount", text: mxn(p.priceCents) })),
            );
          }),
        ),
      ),
    );
  }

  /* ── Ajustes ──────────────────────────────────────────────────── */
  function viewSettings(c, d) {
    c.appendChild(pageHead("Ajustes", "Tu panel, a tu modo."));
    var wrap = h("div", { class: "settings two-col" });
    var left = h("div", { class: "settings" });
    var right = h("div", { class: "settings" });

    var theme = h("div", { class: "seg", role: "group", "aria-label": "Tema" });
    [
      { id: "auto", name: "Automático" },
      { id: "claro", name: "Claro" },
      { id: "oscuro", name: "Oscuro" },
    ].forEach(function (t) {
      theme.appendChild(h("button", { "aria-pressed": d.prefs.theme === t.id ? "true" : "false", onclick: function () { savePrefs({ theme: t.id }); } }, t.name));
    });
    var sw = h("div", { class: "swatches", role: "group", "aria-label": "Color" });
    ACCENTS.forEach(function (a) {
      sw.appendChild(h("button", { class: "swatch", style: "background:" + a.color, title: a.name, "aria-label": a.name, "aria-pressed": d.prefs.accent === a.id ? "true" : "false", onclick: function () { savePrefs({ accent: a.id }); } }, d.prefs.accent === a.id ? icon("check", 18) : null));
    });
    left.appendChild(card("Apariencia", null, h("div", { class: "stack" }, h("div", { class: "field" }, h("span", { text: "Tema" }), theme), h("div", { class: "field" }, h("span", { text: "Color" }), sw))));

    var rows = h("div");
    d.prefs.widgets.forEach(function (w, i) {
      var box = h("input", { type: "checkbox", checked: w.on, "aria-label": "Mostrar " + WIDGET_NAMES[w.id], onchange: function () { toggleWidget(i); } });
      rows.appendChild(
        h(
          "div",
          { class: "widget-row" + (w.on ? "" : " off") },
          h("span", { class: "name", text: WIDGET_NAMES[w.id] }),
          h("button", { class: "icon-btn sm", "aria-label": "Subir", disabled: i === 0, onclick: function () { moveWidget(i, -1); } }, icon("up", 16)),
          h("button", { class: "icon-btn sm", "aria-label": "Bajar", disabled: i === d.prefs.widgets.length - 1, onclick: function () { moveWidget(i, 1); } }, icon("down", 16)),
          h("label", { class: "switch" }, box, h("span")),
        ),
      );
    });
    left.appendChild(card("Tarjetas del inicio", h("button", { class: "more", onclick: resetWidgets }, "Restablecer"), rows));

    var picker = h("input", { type: "file", accept: "image/*", class: "sr", "aria-label": "Elegir foto", onchange: function (e) { pickPhoto(e.target.files && e.target.files[0]); e.target.value = ""; } });
    left.insertBefore(
      card(
        "Tu foto",
        null,
        h(
          "div",
          { class: "photo-row" },
          meAvatar("xl"),
          h(
            "div",
            { class: "stack grow" },
            h("p", { class: "small muted", style: "margin:0", text: d.photo && d.photo.source === "propia" ? "La que subiste. Solo se ve en tu panel." : d.photo ? "La de tu WhatsApp. Puedes subir otra o tu logo." : "Si tu foto de WhatsApp es pública, aparece sola. O sube la que quieras, como tu logo." }),
            h(
              "div",
              { class: "photo-actions" },
              h("button", { class: "btn sm", type: "button", onclick: function () { picker.click(); } }, icon("edit", 16), d.photo ? "Cambiar" : "Subir foto"),
              d.photo ? h("button", { class: "btn sm ghost", type: "button", onclick: removePhoto }, "Quitar") : null,
              picker,
            ),
          ),
        ),
      ),
      left.firstChild,
    );
    var name = h("input", { class: "input", name: "name", value: d.me.name || "", maxlength: 60, autocomplete: "name" });
    var business = h("input", { class: "input", name: "business", value: d.me.business || "", maxlength: 80, autocomplete: "organization" });
    var goal = h("input", { class: "input", name: "goal", inputmode: "decimal", value: d.goalCents ? pesosText(d.goalCents) : "", placeholder: "Ej. 2000" });
    var saveBtn = h("button", { class: "btn", type: "submit" }, "Guardar");
    right.appendChild(
      card(
        "Tu negocio",
        null,
        h(
          "form",
          {
            class: "form",
            onsubmit: function (e) {
              e.preventDefault();
              saveBtn.disabled = true;
              api("ajustes", { method: "POST", body: { name: name.value, business: business.value, goal: goal.value.replace(/[$,\s]/g, "") } })
                .then(function (res) {
                  if (res.ok) {
                    state.data.me = res.me;
                    state.data.goalCents = res.goalCents;
                    renderChrome();
                    toast("Guardado");
                  } else toast(res.error === "meta" ? "Esa meta no es un monto válido" : "No se pudo guardar");
                })
                .finally(function () {
                  saveBtn.disabled = false;
                });
            },
          },
          h("label", { class: "field" }, h("span", { text: "Tu nombre" }), name),
          h("label", { class: "field" }, h("span", { text: "Nombre del negocio" }, h("small", { text: " · sale en tu corte" })), business),
          h("label", { class: "field" }, h("span", { text: "Meta de venta diaria (pesos)" }), goal),
          saveBtn,
        ),
      ),
    );

    var bank = d.bank;
    right.appendChild(
      card(
        "Cuenta de depósito",
        null,
        h(
          "div",
          { class: "stack" },
          bank
            ? h("div", { class: "item", style: "padding:0" }, h("div", { class: "avatar" }, icon("bank", 18)), h("div", { class: "body" }, h("div", { class: "title", text: "•••• " + bank.last4 }), h("div", { class: "sub", text: bank.holder })), h("span", { class: "pill " + (bank.status === "ACTIVE" ? "paid" : bank.status === "ERROR" ? "failed" : "pending"), text: bank.status === "ACTIVE" ? "Activa" : bank.status === "ERROR" ? "Con error" : "Activándose" }))
            : h("p", { class: "small muted", style: "margin:0", text: "Registra la CLABE donde quieres recibir tus cobros. Zaldo nunca guarda tu dinero ni tu CLABE completa." }),
          h("button", { class: "btn " + (bank ? "ghost" : ""), onclick: registerAccount }, bank ? "Cambiar de cuenta" : "Registrar mi cuenta"),
        ),
      ),
    );

    var plans = h("div", { class: "plans" });
    d.plan.all.forEach(function (p) {
      var current = p.id === d.plan.id;
      plans.appendChild(
        h(
          "div",
          { class: "plan-opt" + (current ? " current" : "") },
          h("div", { class: "body" }, h("b", { text: p.name }), h("div", { class: "small muted", text: p.perks })),
          h("div", { class: "end", style: "text-align:right" }, h("div", { class: "price", text: p.priceCents ? mxnShort(p.priceCents) : "$0" }), current ? h("span", { class: "pill paid", text: "Tu plan" }) : p.priceCents ? h("button", { class: "link small", onclick: function () { openChat("Quiero el plan " + p.name); } }, "Elegir") : null),
        ),
      );
    });
    right.appendChild(card("Planes", null, plans));

    right.appendChild(
      card(
        "Sesión",
        null,
        h(
          "div",
          { class: "stack" },
          h("p", { class: "small muted", style: "margin:0", text: "Tu sesión dura 30 días en este dispositivo. Si perdiste un celular, ciérrala en todos lados." }),
          h("button", { class: "btn ghost", onclick: logout }, icon("logout", 16), "Cerrar sesión aquí"),
          h("button", { class: "btn danger", onclick: logoutAll }, "Cerrar sesión en todos lados"),
          h("p", { class: "small muted", style: "margin:6px 0 0" }, h("a", { href: "/terminos.html", target: "_blank" }, "Términos"), " · ", h("a", { href: "/privacidad.html", target: "_blank" }, "Privacidad"), " · ", h("a", { href: "/ia-responsable.html", target: "_blank" }, "IA responsable"), d.build ? " · versión " + d.build : ""),
        ),
      ),
    );
    wrap.appendChild(left);
    wrap.appendChild(right);
    c.appendChild(wrap);
  }

  function viewMore(c) {
    c.appendChild(pageHead("Más"));
    var items = [
      { href: "#clientes", icon: "users", name: "Clientes", sub: "Quién te paga y cuánto" },
      { href: "#catalogo", icon: "tag", name: "Catálogo", sub: "Tus productos y precios" },
      { href: "#ajustes", icon: "gear", name: "Ajustes", sub: "Apariencia, negocio, cuenta y plan" },
    ];
    c.appendChild(
      h(
        "div",
        { class: "menu-list" },
        items.map(function (i) {
          return h("a", { class: "menu-item", href: i.href }, h("span", { class: "ico" }, icon(i.icon)), h("span", { class: "body" }, i.name, h("span", { class: "sub", text: i.sub })), icon("chevron", 18));
        }),
        h("button", { class: "menu-item", onclick: logout }, h("span", { class: "ico" }, icon("logout")), h("span", { class: "body" }, "Cerrar sesión", h("span", { class: "sub", text: "En este dispositivo" }))),
      ),
    );
    c.appendChild(bocinaCard());
  }

  /** La Bocina Zaldo: la pantalla del mostrador que suena y dice el monto cuando cae un pago. */
  function bocinaCard() {
    var busy = false;
    function link(then) {
      if (busy) return;
      busy = true;
      api("bocina", { method: "POST" }).then(
        function (res) {
          busy = false;
          if (!res.ok || !res.url) return toast("No pude crear el link de la bocina");
          then(res.url);
        },
        function () {
          busy = false;
        },
      );
    }
    return card(
      "Bocina Zaldo",
      null,
      h(
        "div",
        { class: "bocina" },
        h("p", { class: "small muted", style: "margin:0 0 12px", text: "Abre esta pantalla en el celular o la tablet del mostrador: suena y dice el monto en cuanto cae un pago. Solo con dinero que CoDi ya confirmó; si no sonó, no cayó." }),
        h(
          "div",
          { class: "row-actions" },
          h("button", { class: "btn sm", onclick: function () { link(function (url) { location.href = url; }); } }, icon("speaker", 16), "Abrir aquí"),
          h("button", { class: "btn sm ghost", onclick: function () { link(function (url) { copy(url, "Link copiado: ábrelo en el celular del mostrador"); }); } }, icon("copy", 16), "Copiar link"),
        ),
        h("p", { class: "small muted", style: "margin:12px 0 0", text: "Solo enseña montos y horas. Si pierdes ese celular, usa «Cerrar en todos lados» en Ajustes." }),
      ),
    );
  }

  /** Recorta al centro, la deja en 320×320 y la comprime: sube ~30 KB y sin los datos de la cámara (EXIF). */
  function pickPhoto(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) return toast("Elige una imagen");
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      var size = 320;
      var canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      var ctx = canvas.getContext("2d");
      var side = Math.min(img.naturalWidth, img.naturalHeight);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      toast("Subiendo tu foto…");
      api("foto", { method: "POST", body: { image: canvas.toDataURL("image/jpeg", 0.86) } }).then(function (res) {
        if (!res.ok) return toast(res.error && res.error.length > 12 ? res.error : "No se pudo subir la foto");
        state.data.photo = res.photo;
        syncPhoto();
        toast("Listo, ya tienes foto");
      }, function () {});
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      toast("No pude abrir esa imagen");
    };
    img.src = url;
  }
  function removePhoto() {
    api("foto", { method: "POST", body: { remove: true } }).then(function (res) {
      if (!res.ok) return toast("No se pudo quitar");
      state.data.photo = null;
      syncPhoto();
      renderMain();
      toast("Foto quitada");
    }, function () {});
  }

  function logout() {
    saveSession(null);
    clearInterval(pollTimer);
    renderGate(null);
  }
  function logoutAll() {
    if (!confirm("¿Cerrar tu panel en todos tus dispositivos? Vas a tener que pedirle un link nuevo a Zaldo.")) return;
    api("salir-todo", { method: "POST", body: {} }).then(function () {
      logout();
    }, function () {});
  }
  function registerAccount() {
    var win = window.open("", "_blank");
    api("cuenta", { method: "POST", body: {} }).then(
      function (res) {
        if (res.ok && res.url) {
          if (win) win.location.href = res.url;
          else location.href = res.url;
        } else {
          if (win) win.close();
          toast("No se pudo abrir el registro. Escríbele a Zaldo «registrar mi cuenta».");
        }
      },
      function () {
        if (win) win.close();
      },
    );
  }

  /* ── Diálogos ─────────────────────────────────────────────────── */
  function sheet(title, body, onClose) {
    var dialog = h("dialog", { class: "sheet", "aria-label": title });
    dialog.appendChild(h("div", { class: "sheet-grip" }));
    dialog.appendChild(h("div", { class: "sheet-head" }, h("h2", { text: title }), h("button", { class: "icon-btn", "aria-label": "Cerrar", onclick: function () { dialog.close(); } }, icon("close"))));
    dialog.appendChild(h("div", { class: "sheet-body" }, body));
    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", function () {
      dialog.remove();
      if (onClose) onClose();
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    return dialog;
  }

  function openChargeDetail(c) {
    var rows = [
      ["Estado", STATUS[c.status] || c.status],
      ["Quién", payerName(c)],
      c.phone ? ["Celular", phoneText(c.phone)] : null,
      ["Concepto", c.concept],
      ["Cómo", METHOD[c.method] || c.method],
      ["Creado", when(c.createdAt)],
      c.paidAt ? ["Pagado", when(c.paidAt)] : null,
      c.tipCents ? ["Propina", mxn(c.tipCents)] : null,
    ].filter(Boolean);
    var body = h("div");
    body.appendChild(h("div", { class: "big-amount", text: c.openAmount && !c.amountCents ? "Monto abierto" : mxn(c.amountCents) }));
    body.appendChild(h("span", { class: "pill " + c.status, text: STATUS[c.status] }));
    if (c.items && c.items.length) {
      body.appendChild(h("div", { class: "day-label", style: "padding-top:18px" }, h("span", { text: "Ticket" })));
      body.appendChild(h("dl", { class: "detail" }, c.items.map(function (i) { return h("div", null, h("dt", { text: i.qty + " × " + i.name }), h("dd", { text: mxn(i.qty * i.unitCents) })); })));
    }
    body.appendChild(h("dl", { class: "detail", style: "margin-top:14px" }, rows.map(function (r) { return h("div", null, h("dt", { text: r[0] }), h("dd", { text: r[1] })); })));
    var actions = h("div", { class: "stack" });
    if (c.linkUrl) actions.appendChild(linkBox(c.linkUrl));
    var dialog;
    if (c.status === "pending") {
      actions.appendChild(h("button", { class: "btn", onclick: function () { dialog.close(); openChat("¿Ya pagó " + payerName(c) + " el cobro de " + mxn(c.amountCents) + "?"); } }, icon("spark", 16), "Preguntarle a Zaldo si ya pagó"));
    } else if (c.status === "expired" || c.status === "cancelled" || c.status === "failed") {
      if (c.payer && c.phone) actions.appendChild(h("button", { class: "btn", onclick: function () { dialog.close(); openCharge({ name: c.payer, phone: c.phone, amount: pesosText(c.amountCents), concept: c.concept }); } }, "Volver a cobrarlo"));
    } else if (c.status === "paid" && c.phone && c.payer && c.payer !== "ti") {
      actions.appendChild(h("button", { class: "btn ghost", onclick: function () { dialog.close(); openCharge({ name: c.payer, phone: c.phone, concept: c.concept }); } }, "Cobrarle otra vez"));
    }
    body.appendChild(actions);
    dialog = sheet("Cobro", body);
  }

  function openClient(x) {
    var body = h("div", { class: "stack" });
    body.appendChild(h("dl", { class: "detail" }, [["Celular", x.phone ? phoneText(x.phone) : "—"], ["Te ha pagado", mxn(x.cents)], ["Pagos", String(x.count)], ["Último pago", x.lastAt ? when(x.lastAt) : "—"]].map(function (r) { return h("div", null, h("dt", { text: r[0] }), h("dd", { text: r[1] })); })));
    var dialog;
    body.appendChild(h("button", { class: "btn", onclick: function () { dialog.close(); openCharge({ name: x.name, phone: x.phone || "" }); } }, icon("plus", 16), "Cobrarle"));
    body.appendChild(h("button", { class: "btn ghost", onclick: function () { dialog.close(); state.cobros.q = x.name; state.cobros.status = "todos"; location.hash = "#cobros"; } }, "Ver sus cobros"));
    dialog = sheet(x.name, body);
  }

  var METHODS = [
    { id: "push", name: "A su celular" },
    { id: "qr", name: "QR" },
    { id: "link", name: "Link" },
  ];
  function openCharge(prefill) {
    if (prefill && prefill.type) prefill = null; // vino de un clic
    prefill = prefill || {};
    var method = "push";
    var amount = h("input", { class: "input money", inputmode: "decimal", placeholder: "0", "aria-label": "Monto en pesos", value: prefill.amount || "", required: true, autocomplete: "off" });
    var who = h("input", { class: "input", placeholder: "Ej. Ana", value: prefill.name || "", list: "zaldo-clientes", autocomplete: "off", maxlength: 60 });
    var phone = h("input", { class: "input", type: "tel", inputmode: "numeric", placeholder: "10 dígitos", value: prefill.phone || "", autocomplete: "off", maxlength: 14 });
    var concept = h("input", { class: "input", placeholder: "Ej. corte de cabello", value: prefill.concept || "", maxlength: 80, autocomplete: "off" });
    var list = h(
      "datalist",
      { id: "zaldo-clientes" },
      state.data.clients.slice(0, 80).map(function (c) { return h("option", { value: c.name }); }),
    );
    var phoneField = h("label", { class: "field" }, h("span", { text: "Su celular" }, h("small", { text: " · le llega la notificación CoDi" })), phone);
    var seg = h("div", { class: "seg", role: "group", "aria-label": "Cómo cobrar" });
    function paintSeg() {
      clear(seg);
      METHODS.forEach(function (m) {
        seg.appendChild(h("button", { type: "button", "aria-pressed": method === m.id ? "true" : "false", onclick: function () { method = m.id; paintSeg(); } }, m.name));
      });
      phoneField.hidden = method !== "push";
    }
    who.addEventListener("change", function () {
      var match = state.data.clients.filter(function (c) { return fold(c.name) === fold(who.value); })[0];
      if (match && match.phone && !phone.value) phone.value = match.phone;
    });
    var error = h("div", { class: "banner warn", hidden: true, role: "alert" });
    var dialog;
    var form = h(
      "form",
      {
        class: "form",
        onsubmit: function (e) {
          e.preventDefault();
          var pesos = Number(String(amount.value).replace(/[$,\s]/g, ""));
          var digits = phone.value.replace(/\D/g, "").slice(-10);
          var fail = function (text) {
            clear(error).appendChild(h("b", { text: text }));
            error.hidden = false;
          };
          if (!(pesos > 0)) return fail("Escribe cuánto vas a cobrar.");
          if (method === "push" && digits.length !== 10) return fail("Para mandarlo a su celular necesito sus 10 dígitos.");
          var monto = "$" + (pesos % 1 === 0 ? pesos : pesos.toFixed(2));
          var name = who.value.trim();
          var por = concept.value.trim() ? " por " + concept.value.trim() : "";
          var text;
          if (method === "push") text = "Cóbrale " + monto + (name ? " a " + name : "") + " al " + digits + por;
          else if (method === "qr") text = "Hazme un QR de " + monto + por + (name ? " para " + name : "");
          else text = "Hazme un link de pago de " + monto + (name ? " para " + name : "") + por;
          dialog.close();
          openChat(text);
        },
      },
      h("label", { class: "field" }, h("span", { text: "¿Cuánto?" }), h("div", { class: "money-wrap" }, amount)),
      h("div", { class: "field" }, h("span", { text: "¿Cómo?" }), seg),
      h("label", { class: "field" }, h("span", { text: "¿A quién?" }, h("small", { text: " · opcional" })), who, list),
      phoneField,
      h("label", { class: "field" }, h("span", { text: "¿Por qué?" }, h("small", { text: " · opcional" })), concept),
      error,
      h("button", { class: "btn lg block", type: "submit" }, "Preparar cobro"),
      h("p", { class: "sheet-note", text: "Zaldo te enseña la tarjeta del cobro y solo sale cuando tú la confirmas." }),
    );
    paintSeg();
    dialog = sheet("Nuevo cobro", form);
    setTimeout(function () { amount.focus(); }, 60);
  }

  var NOTE_KINDS = [
    { id: "ingreso", name: "Venta en efectivo" },
    { id: "gasto", name: "Gasto" },
    { id: "deuda", name: "Me deben" },
    { id: "debo", name: "Yo debo" },
  ];
  function openNote(kind) {
    var current = NOTE_KINDS.some(function (k) { return k.id === kind; }) ? kind : "ingreso";
    var amount = h("input", { class: "input money", inputmode: "decimal", placeholder: "0", "aria-label": "Monto en pesos", autocomplete: "off" });
    var what = h("input", { class: "input", maxlength: 80, autocomplete: "off" });
    var who = h("input", { class: "input", maxlength: 60, autocomplete: "off", list: "zaldo-clientes-n" });
    var cat = h("select", { class: "select" }, CATEGORIES.map(function (c) { return h("option", { value: c, text: c[0].toUpperCase() + c.slice(1) }); }));
    var whatLabel = h("span");
    var whoField = h("label", { class: "field" }, h("span", { text: "¿Quién?" }), who, h("datalist", { id: "zaldo-clientes-n" }, state.data.clients.slice(0, 80).map(function (c) { return h("option", { value: c.name }); })));
    var catField = h("label", { class: "field" }, h("span", { text: "Categoría" }), cat);
    var seg = h("div", { class: "seg", role: "group", "aria-label": "Qué apuntas" });
    function paint() {
      clear(seg);
      NOTE_KINDS.forEach(function (k) {
        seg.appendChild(h("button", { type: "button", "aria-pressed": current === k.id ? "true" : "false", onclick: function () { current = k.id; paint(); } }, k.name));
      });
      whoField.hidden = current !== "deuda" && current !== "debo";
      catField.hidden = current !== "gasto";
      whatLabel.textContent = current === "gasto" ? "¿En qué?" : current === "ingreso" ? "¿Qué vendiste? (opcional)" : "¿De qué? (opcional)";
      what.placeholder = current === "gasto" ? "Ej. harina" : current === "ingreso" ? "Ej. 3 tacos" : "Ej. 2 cortes";
    }
    var error = h("div", { class: "banner warn", hidden: true, role: "alert" });
    var dialog;
    var form = h(
      "form",
      {
        class: "form",
        onsubmit: function (e) {
          e.preventDefault();
          var pesos = Number(String(amount.value).replace(/[$,\s]/g, ""));
          var fail = function (text) {
            clear(error).appendChild(h("b", { text: text }));
            error.hidden = false;
          };
          if (!(pesos > 0)) return fail("Escribe el monto.");
          var monto = "$" + (pesos % 1 === 0 ? pesos : pesos.toFixed(2));
          var detail = what.value.trim();
          var person = who.value.trim();
          if ((current === "deuda" || current === "debo") && !person) return fail("¿Quién?");
          var text;
          if (current === "gasto") text = "Apunta un gasto de " + monto + " en " + cat.value + (detail ? ": " + detail : "");
          else if (current === "ingreso") text = "Apunta una venta en efectivo de " + monto + (detail ? ": " + detail : "");
          else if (current === "deuda") text = "Apunta que " + person + " me debe " + monto + (detail ? " de " + detail : "");
          else text = "Apunta que le debo " + monto + " a " + person + (detail ? " por " + detail : "");
          dialog.close();
          openChat(text);
        },
      },
      h("div", { class: "field" }, h("span", { text: "¿Qué apuntas?" }), seg),
      h("label", { class: "field" }, h("span", { text: "¿Cuánto?" }), h("div", { class: "money-wrap" }, amount)),
      whoField,
      catField,
      h("label", { class: "field" }, whatLabel, what),
      error,
      h("button", { class: "btn lg block", type: "submit" }, "Apuntar"),
      h("p", { class: "sheet-note", text: "Apuntar no mueve dinero: solo lleva tu caja al día." }),
    );
    paint();
    dialog = sheet("Apuntar", form);
    setTimeout(function () { amount.focus(); }, 60);
  }

  function openProduct(p) {
    var name = h("input", { class: "input", value: p ? p.name : "", maxlength: 60, required: true, placeholder: "Ej. Corte de cabello" });
    var price = h("input", { class: "input money", inputmode: "decimal", value: p ? pesosText(p.priceCents) : "", placeholder: "0", "aria-label": "Precio en pesos" });
    var error = h("div", { class: "banner warn", hidden: true, role: "alert" });
    var dialog;
    var send = function (body) {
      return api("producto", { method: "POST", body: body }).then(function (res) {
        if (!res.ok) {
          clear(error).appendChild(h("b", { text: res.error === "precio" ? "Ese precio no es válido." : res.error === "tope" ? "Llegaste al máximo de productos." : "Escribe el nombre." }));
          error.hidden = false;
          return;
        }
        dialog.close();
        toast(body.remove ? "Producto borrado" : "Guardado");
        load();
      });
    };
    var form = h(
      "form",
      {
        class: "form",
        onsubmit: function (e) {
          e.preventDefault();
          send({ name: name.value, price: price.value.replace(/[$,\s]/g, ""), previous: p ? p.name : undefined });
        },
      },
      h("label", { class: "field" }, h("span", { text: "Nombre" }), name),
      h("label", { class: "field" }, h("span", { text: "Precio" }), h("div", { class: "money-wrap" }, price)),
      error,
      h("button", { class: "btn lg block", type: "submit" }, "Guardar"),
      p ? h("button", { class: "btn danger block", type: "button", onclick: function () { if (confirm("¿Borrar " + p.name + " del catálogo?")) send({ name: p.name, remove: true }); } }, icon("trash", 16), "Borrar") : null,
    );
    dialog = sheet(p ? "Editar producto" : "Nuevo producto", form);
    setTimeout(function () { (p ? price : name).focus(); }, 60);
  }

  /* ── Chat con Zaldo ───────────────────────────────────────────── */
  function buildChat() {
    els.log = h("div", { class: "chat-log", role: "log", "aria-live": "polite", "aria-label": "Conversación con Zaldo" });
    els.input = h("textarea", { class: "textarea", rows: 1, placeholder: "Escríbele a Zaldo…", "aria-label": "Mensaje para Zaldo", maxlength: 1000 });
    els.sendBtn = h("button", { class: "btn send", type: "submit", "aria-label": "Enviar" }, icon("send"));
    els.suggest = h("div", { class: "chat-suggest" }, h("div", { class: "chips" }, SUGGEST.map(function (t) { return h("button", { class: "chip", type: "button", onclick: function () { send(t); } }, t); })));
    els.input.addEventListener("input", grow);
    els.input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(hover: hover)").matches) {
        e.preventDefault();
        submit();
      }
    });
    els.chat = h(
      "aside",
      { class: "chat", "aria-label": "Chat con Zaldo" },
      h(
        "div",
        { class: "chat-head" },
        h("div", { class: "who" }, h("img", { src: "/assets/zaldo-cube.png", alt: "" }), h("div", null, h("b", { text: "Zaldo" }), h("span", { text: "Tu agente · la misma conversación que en WhatsApp" }))),
        h("button", { class: "icon-btn close-chat", "aria-label": "Cerrar chat", onclick: closeChat }, icon("close")),
      ),
      els.log,
      els.suggest,
      h("form", { class: "chat-form", onsubmit: function (e) { e.preventDefault(); submit(); } }, els.input, els.sendBtn),
    );
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.chatOpen && !document.querySelector("dialog[open]")) closeChat();
    });
  }
  function grow() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(140, els.input.scrollHeight) + "px";
  }
  function docked() {
    return window.matchMedia("(min-width: 1280px)").matches;
  }
  function openChat(text) {
    state.chatOpen = true;
    els.chat.classList.add("open");
    if (!docked()) document.body.style.overflow = window.matchMedia("(max-width: 859px)").matches ? "hidden" : "";
    scrollChat();
    if (typeof text === "string" && text) send(text);
    else setTimeout(function () { els.input.focus(); }, 280);
  }
  function closeChat() {
    state.chatOpen = false;
    els.chat.classList.remove("open");
    document.body.style.overflow = "";
  }
  function scrollChat() {
    requestAnimationFrame(function () {
      els.log.scrollTop = els.log.scrollHeight;
    });
  }

  function loadChat() {
    return api("chat")
      .then(function (res) {
        state.chat = res.ok ? res.messages : [];
        state.chatLoaded = true;
        paintChat();
      })
      .catch(function () {});
  }
  function paintChat() {
    clear(els.log);
    els.log.appendChild(h("div", { class: "chat-intro", text: "Pídele lo que necesites: «cóbrale 150 a Ana», «corte de la semana», «¿quién me debe?». Los cobros siempre te piden confirmar." }));
    state.chat.forEach(function (m, i) {
      els.log.appendChild(message(m, i === state.chat.length - 1));
    });
    els.suggest.hidden = state.chat.length > 0;
    scrollChat();
  }
  function message(m, live) {
    var box = h("div", { class: "msg " + (m.role === "user" ? "user" : "assistant") });
    var bubble = h("div", { class: "bubble" });
    if (m.kind === "image") {
      bubble.appendChild(h("img", { src: m.src, alt: "Código QR", width: 260, height: 260 }));
      bubble.appendChild(richText(m.caption));
    } else bubble.appendChild(richText(m.text));
    box.appendChild(bubble);
    if (m.kind === "buttons" && m.options && m.options.length) {
      var actions = h("div", { class: "msg-actions" });
      m.options.forEach(function (o, j) {
        var b = h("button", {
          class: "btn sm " + (j === 0 ? "" : "ghost"),
          disabled: !live && m.options[0].id.slice(0, 2) !== "c:" ? true : null,
          onclick: function () {
            actions.querySelectorAll("button").forEach(function (x) { x.disabled = true; });
            send(o.label, o.id);
          },
        }, o.label);
        actions.appendChild(b);
      });
      box.appendChild(actions);
    }
    if (m.at) box.appendChild(h("div", { class: "time", text: when(m.at) }));
    return box;
  }
  function submit() {
    var text = els.input.value.trim();
    if (!text || state.sending) return;
    els.input.value = "";
    grow();
    send(text);
  }
  function send(text, button) {
    if (state.sending) return;
    state.sending = true;
    els.sendBtn.disabled = true;
    els.suggest.hidden = true;
    var mine = { kind: "text", role: "user", text: text, at: Date.now() };
    state.chat.push(mine);
    els.log.appendChild(message(mine, false));
    var typing = h("div", { class: "msg assistant" }, h("div", { class: "bubble typing", "aria-label": "Zaldo está escribiendo" }, h("i"), h("i"), h("i")));
    els.log.appendChild(typing);
    scrollChat();
    api("chat", { method: "POST", body: button ? { button: button } : { text: text } })
      .then(function (res) {
        typing.remove();
        var replies = res.ok ? res.messages : [{ kind: "text", role: "assistant", text: res.error === "cobro" ? "Ese cobro ya no está disponible." : "No pude mandar eso. Inténtalo otra vez." }];
        if (!replies.length) replies = [{ kind: "text", role: "assistant", text: "Listo." }];
        replies.forEach(function (m, i) {
          m.at = Date.now();
          state.chat.push(m);
          els.log.appendChild(message(m, i === replies.length - 1));
        });
        scrollChat();
        load(true);
      })
      .catch(function (error) {
        typing.remove();
        if (error && error.message === "sin_sesion") return;
        var m = { kind: "text", role: "assistant", text: "Sin conexión. Mándamelo otra vez cuando vuelva el internet." };
        els.log.appendChild(message(m, false));
        scrollChat();
      })
      .finally(function () {
        state.sending = false;
        els.sendBtn.disabled = false;
        if (state.chatOpen && window.matchMedia("(hover: hover)").matches) els.input.focus();
      });
  }

  boot();
})();
