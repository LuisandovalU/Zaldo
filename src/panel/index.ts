/**
 * El panel web de cada persona: /panel.
 *
 * Es la consola de su negocio, la misma caja que lleva por WhatsApp pero en
 * grande: ventas, cobros, caja, clientes, catálogo y su plan, con el agente a
 * un lado para preguntarle o pedirle lo que sea. El agente es el mismo de
 * WhatsApp (handleInbound): la conversación es una sola, y un cobro se manda
 * igual que allá, con su tarjeta y su Confirmar.
 *
 * Cómo se entra: se le escribe a Zaldo "mi panel" y manda un link firmado, de
 * un solo uso y que dura 30 minutos. El token viaja en el fragmento (#t=...),
 * así que no queda en ningún log ni sale en el Referer. La página lo cambia por
 * una sesión de 30 días que guarda el navegador y manda en cada llamada como
 * Authorization: Bearer (sin cookies: nada de CSRF). "Cerrar sesión en todos
 * lados" sube la época del perfil y todas las sesiones anteriores dejan de valer.
 *
 * El HTML, el JS y el CSS salen de aquí mismo (src/panel/assets.ts, generado
 * desde src/panel/client con `npm run panel:build`), así que el panel se
 * publica con el bot y no hace falta tocar el servidor.
 */
import { randomUUID } from "node:crypto";
import { ownBank } from "../agent.js";
import { CATEGORIES, normalizeCategory, openDebts, owed, periodRange, type Period } from "../caja.js";
import { accountLink, esc } from "../cuenta.js";
import { whatsappStyle } from "../estilo.js";
import { ackInbound, handleInbound, type FlowDeps } from "../flows.js";
import type { Outbound } from "../inbound.js";
import { counterLink } from "../mostrador.js";
import { mexicoDayStart, parsePesosToCents } from "../money.js";
import { currentPlan, paidThisMonth, PLANS } from "../planes.js";
import { fold, type Charge, type PanelPrefs, type Profile } from "../store.js";
import { bocinaLink, epochOf, openSession, sessionOwner } from "./acceso.js";
import { handleBocina } from "./bocina.js";
import { dropPhoto, savePhoto, type PhotoStore } from "./fotos.js";
import { PANEL_CSS, PANEL_JS, PANEL_VERSION } from "./assets.js";

export { openSession, panelLink, PANEL_LINK_TTL_MS, PANEL_SESSION_MS, sessionOwner } from "./acceso.js";

/** El número del demo público, por si el puente todavía no sabe el suyo. */
const PUBLIC_BOT = "525649774094";
const DAY = 24 * 60 * 60 * 1000;

export interface PanelDeps {
  flows: FlowDeps;
  /** El número de WhatsApp del bot, para el botón de "pedir mi acceso". */
  botNumber?: () => string | null;
  build?: string;
  /** Dónde viven las fotos de perfil. Sin esto, el panel usa iniciales. */
  photos?: PhotoStore;
}

export interface PanelRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | undefined>;
  body: () => Promise<Buffer>;
}

export interface PanelReply {
  status: number;
  type: string;
  body: string | Buffer;
}

/* ── Límite por IP para entrar ──────────────────────────────────────── */

const ENTRY_WINDOW_MS = 10 * 60 * 1000;
const ENTRY_MAX = 20;
const entries = new Map<string, number[]>();

function clientIp(headers: Record<string, string | undefined>): string {
  return (headers["x-forwarded-for"] ?? headers["x-real-ip"] ?? "").split(",")[0]?.trim() || "local";
}

function entryAllowed(ip: string, now: number): boolean {
  const recent = (entries.get(ip) ?? []).filter((at) => now - at < ENTRY_WINDOW_MS);
  if (recent.length >= ENTRY_MAX) return false;
  recent.push(now);
  entries.set(ip, recent);
  if (entries.size > 5000) entries.clear();
  return true;
}

/** Solo para las pruebas. */
export function _resetPanelLimits(): void {
  entries.clear();
}

/* ── Lo que enseña el tablero ───────────────────────────────────────── */

/** Las tarjetas del inicio, en su orden de fábrica. */
export const WIDGETS = [
  "hoy",
  "meta",
  "ventas",
  "atajos",
  "recientes",
  "porcobrar",
  "gastos",
  "clientes",
  "recurrentes",
  "plan",
  "mostrador",
] as const;

export const ACCENTS = ["tinta", "esmeralda", "cobalto", "uva", "coral", "ambar"] as const;

export function cleanPrefs(raw: unknown, current: PanelPrefs = {}): PanelPrefs {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const next: PanelPrefs = { ...current };
  if (input.theme === "auto" || input.theme === "claro" || input.theme === "oscuro") next.theme = input.theme;
  if (typeof input.accent === "string" && (ACCENTS as readonly string[]).includes(input.accent)) next.accent = input.accent;
  if (Array.isArray(input.widgets)) {
    const seen = new Set<string>();
    const list: { id: string; on: boolean }[] = [];
    for (const item of input.widgets.slice(0, 40)) {
      const id = item && typeof item === "object" ? String((item as Record<string, unknown>).id ?? "") : "";
      if (!(WIDGETS as readonly string[]).includes(id) || seen.has(id)) continue;
      seen.add(id);
      list.push({ id, on: (item as Record<string, unknown>).on !== false });
    }
    // Una tarjeta nueva que la persona todavía no ha visto aparece al final, encendida.
    for (const id of WIDGETS) if (!seen.has(id)) list.push({ id, on: true });
    next.widgets = list;
  }
  return next;
}

function prefsOut(prefs: PanelPrefs | undefined): Required<Omit<PanelPrefs, "epoch">> {
  const clean = cleanPrefs({ widgets: prefs?.widgets ?? [] }, prefs ?? {});
  return { theme: clean.theme ?? "auto", accent: clean.accent ?? "tinta", widgets: clean.widgets ?? [] };
}

interface ChargeOut {
  id: string;
  payer: string;
  phone: string | null;
  amountCents: number;
  concept: string;
  method: Charge["method"];
  status: Charge["status"];
  createdAt: number;
  paidAt: number | null;
  items?: { name: string; qty: number; unitCents: number }[];
  tipCents?: number;
  reusable?: boolean;
  openAmount?: boolean;
  counter?: boolean;
  linkUrl?: string | null;
}

function chargeOut(charge: Charge): ChargeOut {
  return {
    id: charge.id,
    payer: charge.payerName,
    phone: charge.payerPhone,
    amountCents: charge.amountCents,
    concept: charge.concept,
    method: charge.method,
    status: charge.status,
    createdAt: charge.createdAt,
    paidAt: charge.paidAt,
    ...(charge.items?.length ? { items: charge.items } : {}),
    ...(charge.tipCents ? { tipCents: charge.tipCents } : {}),
    ...(charge.reusable ? { reusable: true } : {}),
    ...(charge.openAmount ? { openAmount: true } : {}),
    ...(charge.counter ? { counter: true } : {}),
    ...(charge.status === "pending" && charge.linkUrl ? { linkUrl: charge.linkUrl } : {}),
  };
}

const PERIODS: Period[] = ["hoy", "ayer", "semana", "mes", "mes_pasado"];

interface CajaOut {
  label: string;
  codiCents: number;
  codiCount: number;
  cashCents: number;
  tipsCents: number;
  soldCents: number;
  spentCents: number;
  leftCents: number;
  averageCents: number;
  byMethod: { method: Charge["method"]; cents: number }[];
  expenses: { category: string; cents: number }[];
  top: { name: string; qty: number; cents: number }[];
  expired: number;
}

/** El corte de un periodo, en números: lo mismo que corteText, para pintarlo. */
export function cajaOf(deps: FlowDeps, owner: string, period: Period, now: number): CajaOut {
  const range = periodRange(period, now);
  const within = (at: number) => at >= range.start && at < range.end;
  const charges = deps.store.listCharges(owner);
  const notes = deps.store.listNotes(owner).filter((note) => within(note.createdAt));
  const paid = charges.filter((charge) => charge.status === "paid" && within(charge.paidAt ?? 0));
  const cashNotes = notes.filter((note) => note.kind === "ingreso");
  const gastos = notes.filter((note) => note.kind === "gasto");
  const codi = paid.reduce((total, charge) => total + charge.amountCents, 0);
  const cash = cashNotes.reduce((total, note) => total + note.amountCents, 0);
  const spent = gastos.reduce((total, note) => total + note.amountCents, 0);
  const byMethod = new Map<Charge["method"], number>();
  for (const charge of paid) byMethod.set(charge.method, (byMethod.get(charge.method) ?? 0) + charge.amountCents);
  const byCategory = new Map<string, number>();
  for (const note of gastos) {
    const category = normalizeCategory(note.category);
    byCategory.set(category, (byCategory.get(category) ?? 0) + note.amountCents);
  }
  const sellers = new Map<string, { name: string; qty: number; cents: number }>();
  const count = (name: string, qty: number, cents: number) => {
    const entry = sellers.get(fold(name)) ?? { name, qty: 0, cents: 0 };
    entry.qty += qty;
    entry.cents += cents;
    sellers.set(fold(name), entry);
  };
  for (const charge of paid) {
    if (charge.items?.length) for (const item of charge.items) count(item.name, item.qty, item.qty * item.unitCents);
    else count(charge.concept, 1, charge.amountCents);
  }
  for (const note of cashNotes) count(note.concept, 1, note.amountCents);
  return {
    label: range.label,
    codiCents: codi,
    codiCount: paid.length,
    cashCents: cash,
    tipsCents: paid.reduce((total, charge) => total + (charge.tipCents ?? 0), 0),
    soldCents: codi + cash,
    spentCents: spent,
    leftCents: codi + cash - spent,
    averageCents: paid.length ? Math.round(codi / paid.length) : 0,
    byMethod: [...byMethod.entries()].map(([method, cents]) => ({ method, cents })),
    expenses: [...byCategory.entries()]
      .sort((a, b) => b[1] - a[1] || CATEGORIES.indexOf(a[0] as never) - CATEGORIES.indexOf(b[0] as never))
      .map(([category, cents]) => ({ category, cents })),
    top: [...sellers.values()].sort((a, b) => b.cents - a.cents).slice(0, 6),
    expired: charges.filter((charge) => charge.status === "expired" && within(charge.createdAt)).length,
  };
}

/** Lo vendido cada día de los últimos `days`, en hora de México: CoDi pagado más efectivo apuntado. */
export function dailySales(deps: FlowDeps, owner: string, now: number, days = 14): { start: number; cents: number; count: number }[] {
  const today = mexicoDayStart(now);
  const series = Array.from({ length: days }, (_, index) => ({ start: today - (days - 1 - index) * DAY, cents: 0, count: 0 }));
  const first = series[0]?.start ?? today;
  const slot = (at: number) => (at >= first && at < today + DAY ? series[Math.floor((at - first) / DAY)] : undefined);
  for (const charge of deps.store.listCharges(owner)) {
    if (charge.status !== "paid" || !charge.paidAt) continue;
    const day = slot(charge.paidAt);
    if (day) {
      day.cents += charge.amountCents;
      day.count += 1;
    }
  }
  for (const note of deps.store.listNotes(owner)) {
    if (note.kind !== "ingreso") continue;
    const day = slot(note.createdAt);
    if (day) {
      day.cents += note.amountCents;
      day.count += 1;
    }
  }
  return series;
}

/** Todo lo que pinta el panel, de una vez. Solo lee el libro. */
export function summary(deps: PanelDeps, owner: string, now: number): Record<string, unknown> {
  const { store, config } = deps.flows;
  const profile = store.getProfile(owner);
  const charges = store.listCharges(owner);
  const { plan, paidAt } = currentPlan(store, owner, now);
  const bank = profile.bank ?? null;
  const active = ownBank(store, owner);
  const debtsOf = (kind: "deuda" | "debo") => {
    const totals = new Map<string, { who: string; cents: number; count: number }>();
    for (const note of openDebts(store, owner, kind)) {
      const who = note.who ?? note.concept;
      const entry = totals.get(fold(who)) ?? { who, cents: 0, count: 0 };
      entry.cents += owed(note);
      entry.count += 1;
      totals.set(fold(who), entry);
    }
    return [...totals.values()].sort((a, b) => b.cents - a.cents);
  };
  // Clientes: quién ha pagado más, con su último pago.
  const clients = new Map<string, { name: string; phone: string | null; cents: number; count: number; lastAt: number }>();
  for (const charge of charges) {
    if (charge.status !== "paid" || charge.reusable || charge.counter) continue;
    const name = charge.payerName || "Sin nombre";
    const id = charge.payerPhone ?? fold(name);
    const entry = clients.get(id) ?? { name, phone: charge.payerPhone, cents: 0, count: 0, lastAt: 0 };
    entry.cents += charge.amountCents;
    entry.count += 1;
    if ((charge.paidAt ?? 0) >= entry.lastAt) {
      entry.lastAt = charge.paidAt ?? 0;
      entry.name = name;
    }
    clients.set(id, entry);
  }
  const contacts = store.listContacts(owner);
  for (const contact of contacts) {
    if (![...clients.values()].some((client) => client.phone === contact.phone || fold(client.name) === fold(contact.name))) {
      clients.set(`c:${contact.phone}`, { name: contact.name, phone: contact.phone, cents: 0, count: 0, lastAt: 0 });
    }
  }
  const pending = charges.filter((charge) => charge.status === "pending" && !charge.reusable);
  const caja: Record<string, CajaOut> = {};
  for (const period of PERIODS) caja[period] = cajaOf(deps.flows, owner, period, now);
  return {
    now,
    build: deps.build ?? "",
    me: {
      name: profile.name ?? null,
      business: profile.business ?? null,
      phone: profile.phone ?? null,
    },
    prefs: prefsOut(profile.panel),
    // Solo una marca para saber si cambió: la imagen se pide aparte, con la sesión.
    photo: profile.photo && deps.photos ? { v: profile.photo.sha, source: profile.photo.source } : null,
    goalCents: profile.dailyGoalCents ?? 0,
    plan: {
      id: plan.id,
      name: plan.name,
      priceCents: plan.priceCents,
      quota: plan.quota,
      used: paidThisMonth(store, owner, now),
      paidAt,
      perks: plan.perks,
      all: Object.values(PLANS).map((item) => ({ id: item.id, name: item.name, priceCents: item.priceCents, quota: item.quota, perks: item.perks })),
    },
    bank: bank ? { status: bank.status, last4: bank.last4, holder: bank.holder, error: bank.error } : null,
    counterLink: active ? counterLink(config, owner) : null,
    testMode: !active && !!config.testMaxCents,
    testMaxCents: !active ? (config.testMaxCents ?? null) : null,
    caja,
    series: dailySales(deps.flows, owner, now, 14),
    pending: { count: pending.length, cents: pending.reduce((total, charge) => total + charge.amountCents, 0) },
    charges: [...charges].sort((a, b) => b.createdAt - a.createdAt).slice(0, 400).map(chargeOut),
    debts: { fiado: debtsOf("deuda"), debo: debtsOf("debo") },
    clients: [...clients.values()].sort((a, b) => b.cents - a.cents || b.lastAt - a.lastAt).slice(0, 200),
    recurrings: store
      .listRecurrings(owner)
      .filter((item) => !item.membership)
      .sort((a, b) => Number(b.active) - Number(a.active) || a.nextAt - b.nextAt)
      .map((item) => ({
        id: item.id,
        payer: item.payerName,
        phone: item.payerPhone,
        amountCents: item.amountCents,
        concept: item.concept,
        every: item.every,
        nextAt: item.nextAt,
        active: item.active,
        missed: item.missed,
      })),
    products: store
      .listProducts(owner)
      .sort((a, b) => a.name.localeCompare(b.name, "es-MX"))
      .map((item) => ({ name: item.name, priceCents: item.priceCents })),
  };
}

/* ── El chat con el agente ──────────────────────────────────────────── */

export type WebMessage =
  | { kind: "text"; role: "assistant" | "user"; text: string; at?: number }
  | { kind: "buttons"; role: "assistant"; text: string; options: { id: string; label: string }[]; at?: number }
  | { kind: "image"; role: "assistant"; src: string; caption: string; at?: number };

/** Lo que el agente contesta, como lo pinta la web. Se viste igual que en WhatsApp. */
export function asWeb(messages: Outbound[]): WebMessage[] {
  return messages.map((message): WebMessage => {
    if (message.kind === "text") return { kind: "text", role: "assistant", text: whatsappStyle(message.text) };
    if (message.kind === "buttons") {
      return {
        kind: "buttons",
        role: "assistant",
        text: whatsappStyle(message.text),
        options: [
          { id: message.yesId, label: "Confirmar" },
          { id: message.noId, label: "Cancelar" },
        ],
      };
    }
    if (message.kind === "choice") {
      return { kind: "buttons", role: "assistant", text: whatsappStyle(message.text), options: message.options.slice(0, 6) };
    }
    return { kind: "image", role: "assistant", src: `data:image/png;base64,${message.png.toString("base64")}`, caption: whatsappStyle(message.caption) };
  });
}

/** La conversación hasta ahora: la misma de WhatsApp. Una tarjeta que sigue esperando trae sus botones. */
export function history(deps: FlowDeps, owner: string): WebMessage[] {
  return deps.store.recentTurns(owner).map((turn): WebMessage => {
    const text = turn.role === "assistant" ? whatsappStyle(turn.content) : turn.content;
    if (turn.role === "assistant" && turn.cardOf) {
      const charge = deps.store.getCharge(turn.cardOf);
      if (charge && charge.owner === owner && charge.status === "awaiting_confirm") {
        return {
          kind: "buttons",
          role: "assistant",
          text,
          at: turn.at,
          options: [
            { id: `c:${charge.id}`, label: "Confirmar" },
            { id: `x:${charge.id}`, label: "Cancelar" },
          ],
        };
      }
    }
    return { kind: "text", role: turn.role, text, at: turn.at };
  });
}

/* ── HTTP ───────────────────────────────────────────────────────────── */

const JSON_TYPE = "application/json; charset=utf-8";

function json(status: number, value: unknown): PanelReply {
  return { status, type: JSON_TYPE, body: JSON.stringify(value) };
}

async function readJson(request: PanelRequest, max: number = 8192): Promise<Record<string, unknown> | null> {
  const raw = await request.body();
  if (raw.length > max) return null;
  try {
    const value = raw.length ? (JSON.parse(raw.toString("utf8")) as unknown) : {};
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function panelShell(botNumber: string): string {
  const number = /^\d{10,15}$/.test(botNumber) ? botNumber : PUBLIC_BOT;
  return `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0a0a0c" media="(prefers-color-scheme: dark)">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>Mi panel · Zaldo</title>
<link rel="icon" type="image/png" href="/assets/zaldo-cube.png">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Manrope:wght@600;700;800&display=swap">
<link rel="stylesheet" href="/panel/app.css?v=${PANEL_VERSION}">
</head><body data-bot="${esc(number)}">
<div id="app" aria-live="polite"><div class="boot"><img src="/assets/zaldo-cube.png" alt="" width="44" height="44"><span>Abriendo tu panel…</span></div></div>
<noscript><p class="noscript">Tu panel necesita JavaScript. Actívalo en tu navegador y recarga la página.</p></noscript>
<script src="/panel/app.js?v=${PANEL_VERSION}" defer></script>
</body></html>`;
}

/** Quien no tiene sesión y pide algo de la API. */
const NO_SESSION = json(401, { ok: false, error: "sin_sesion" });

/** GET /panel, /panel/app.js, /panel/app.css y /panel/api/*. */
export async function handlePanel(deps: PanelDeps, request: PanelRequest): Promise<PanelReply | null> {
  const { method, path } = request;
  const flows = deps.flows;
  const now = flows.now();
  if (path === "/bocina" || path.startsWith("/bocina/")) return handleBocina(flows, request);
  if (path === "/panel" || path === "/panel/") {
    if (method !== "GET") return json(405, { ok: false });
    return { status: 200, type: "text/html; charset=utf-8", body: panelShell(deps.botNumber?.() ?? "") };
  }
  if (path === "/panel/app.js" && method === "GET") return { status: 200, type: "text/javascript; charset=utf-8", body: PANEL_JS };
  if (path === "/panel/app.css" && method === "GET") return { status: 200, type: "text/css; charset=utf-8", body: PANEL_CSS };
  if (!path.startsWith("/panel/api/")) return null;
  const route = path.slice("/panel/api/".length);

  if (route === "entrar") {
    if (method !== "POST") return json(405, { ok: false });
    if (!entryAllowed(clientIp(request.headers), now)) return json(429, { ok: false, error: "espera" });
    const body = await readJson(request, 2048);
    const opened = body && typeof body.t === "string" ? openSession(flows, body.t, now) : null;
    return opened ? json(200, { ok: true, ...opened }) : json(410, { ok: false, error: "vencido" });
  }

  const owner = sessionOwner(flows, request.headers.authorization, now);
  if (!owner) return NO_SESSION;

  if (route === "resumen" && method === "GET") return json(200, { ok: true, ...summary(deps, owner, now) });

  if (route === "bocina" && method === "POST") {
    const url = bocinaLink(flows, owner, now);
    return url ? json(200, { ok: true, url }) : json(503, { ok: false, error: "sin_url" });
  }

  if (route === "chat" && method === "GET") return json(200, { ok: true, messages: history(flows, owner) });

  if (route === "chat" && method === "POST") {
    const body = await readJson(request, 4096);
    if (!body) return json(400, { ok: false, error: "formato" });
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 1000) : "";
    const button = typeof body.button === "string" ? body.button.slice(0, 300) : "";
    const messageId = `panel-${randomUUID()}`;
    let inbound;
    if (/^[cx]:[0-9a-f-]{36}$/i.test(button)) {
      // Un Confirmar solo vale para un cobro suyo que sigue esperando.
      const charge = flows.store.getCharge(button.slice(2));
      if (!charge || charge.owner !== owner) return json(404, { ok: false, error: "cobro" });
      inbound = { type: "button" as const, owner, messageId, buttonId: button };
    } else if (button.startsWith("o:")) inbound = { type: "button" as const, owner, messageId, buttonId: button };
    else if (text) inbound = { type: "text" as const, owner, messageId, text };
    else return json(400, { ok: false, error: "vacio" });
    try {
      const handled = await handleInbound(flows, inbound);
      if (handled.claimed) ackInbound(flows.store, messageId);
      return json(200, { ok: true, messages: asWeb(handled.messages) });
    } catch (error) {
      console.error("zaldo panel chat", error instanceof Error ? error.message : error);
      return json(200, { ok: true, messages: [{ kind: "text", role: "assistant", text: "Se me fue la señal un momento. Mándamelo otra vez, porfa." }] });
    }
  }

  if (route === "ajustes" && method === "POST") {
    const body = await readJson(request);
    if (!body) return json(400, { ok: false, error: "formato" });
    const profile = flows.store.getProfile(owner);
    const next: Profile = { ...profile, panel: { ...cleanPrefs(body.prefs, profile.panel ?? {}), epoch: epochOf(profile) } };
    const text = (value: unknown, max: number) =>
      typeof value === "string" ? value.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max) : undefined;
    const name = text(body.name, 60);
    if (name !== undefined) next.name = name || null;
    const business = text(body.business, 80);
    if (business !== undefined) next.business = business || null;
    if (body.goal !== undefined) {
      const goal = body.goal === "" || body.goal === null ? 0 : parsePesosToCents(body.goal);
      if (goal === null || goal < 0 || goal > 100_000_000) return json(422, { ok: false, error: "meta" });
      next.dailyGoalCents = goal || null;
    }
    flows.store.setProfile(next);
    return json(200, { ok: true, prefs: prefsOut(next.panel), me: { name: next.name ?? null, business: next.business ?? null, phone: next.phone ?? null }, goalCents: next.dailyGoalCents ?? 0 });
  }

  if (route === "producto" && method === "POST") {
    const body = await readJson(request);
    const name = typeof body?.name === "string" ? body.name.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60) : "";
    if (!name) return json(422, { ok: false, error: "nombre" });
    const remove = body?.remove === true;
    const price = remove ? 0 : parsePesosToCents(body?.price);
    if (!remove && (price === null || price <= 0 || price > 10_000_000)) return json(422, { ok: false, error: "precio" });
    if (!remove && flows.store.listProducts(owner).length >= 300 && !flows.store.findProduct(owner, name)) {
      return json(422, { ok: false, error: "tope" });
    }
    if (body?.previous && typeof body.previous === "string" && fold(body.previous) !== fold(name)) {
      flows.store.setProduct({ owner, name: body.previous, priceCents: 0 });
    }
    flows.store.setProduct({ owner, name, priceCents: price ?? 0 });
    return json(200, { ok: true });
  }

  if (route === "foto" && method === "GET") {
    const photo = flows.store.getProfile(owner).photo && deps.photos ? deps.photos.read(owner) : null;
    return photo ? { status: 200, type: photo.type, body: photo.bytes } : json(404, { ok: false });
  }

  if (route === "foto" && method === "POST") {
    if (!deps.photos) return json(503, { ok: false });
    // La foto llega ya recortada y comprimida por el navegador (unos 30 KB), como data URL.
    const body = await readJson(request, 700_000);
    if (!body) return json(413, { ok: false, error: "pesada" });
    if (body.remove === true) {
      dropPhoto(flows.store, deps.photos, owner);
      return json(200, { ok: true, photo: null });
    }
    const match = typeof body.image === "string" ? /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.image) : null;
    if (!match?.[1]) return json(422, { ok: false, error: "formato" });
    const error = savePhoto(flows.store, deps.photos, owner, Buffer.from(match[1], "base64"), "propia", now);
    if (error) return json(422, { ok: false, error });
    const photo = flows.store.getProfile(owner).photo;
    return json(200, { ok: true, photo: photo ? { v: photo.sha, source: photo.source } : null });
  }

  if (route === "cuenta" && method === "POST") {
    // El mismo link firmado que manda el bot con "registrar mi cuenta".
    const link = accountLink(flows.config, owner, now);
    return link ? json(200, { ok: true, url: link }) : json(503, { ok: false });
  }

  if (route === "salir-todo" && method === "POST") {
    const profile = flows.store.getProfile(owner);
    flows.store.setProfile({ ...profile, panel: { ...(profile.panel ?? {}), epoch: epochOf(profile) + 1 } });
    return json(200, { ok: true });
  }

  return json(404, { ok: false, error: "ruta" });
}
