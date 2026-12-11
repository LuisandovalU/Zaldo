/**
 * La página del mostrador: /p/<ref>. Es lo que abre la etiqueta NFC del kit
 * (o el link que comparte el negocio). Quien paga escribe el monto y su
 * celular, y le llega la notificación CoDi a la app de su banco: el dinero cae
 * en la cuenta del negocio y a quien cobra le llega su «Ya cayó».
 *
 * El ref es un HMAC corto del celular del dueño: el número no viaja en la URL
 * y no se puede adivinar el de otro negocio. Solo funciona con la cuenta
 * propia del negocio activa, para que nada caiga en la cuenta de pruebas.
 *
 * Aquí también viven las páginas a las que regresa un link de pago
 * (/pago/listo y /pago/volver). Todas cierran con «¿Tú también cobras?»:
 * cada persona que paga con Zaldo es alguien que también podría cobrar con él.
 */
import { createHash, createHmac } from "node:crypto";
import { ownBank } from "./agent.js";
import type { AppConfig } from "./config.js";
import { esc, page, type PageReply } from "./cuenta.js";
import { formatMxn } from "./money.js";
import { toTenDigits } from "./phone.js";
import type { Store } from "./store.js";

/** El número del demo público, el mismo que anuncia la landing. */
const PUBLIC_BOT = "525649774094";
const DEMO_REF = "demo";
const DEMO_NAME = "Tacos El Güero";

export type CounterPush = (
  owner: string,
  amountCents: number,
  phone: string,
) => Promise<{ ok: true; expirationSec: number } | { ok: false; error: string }>;

export interface CounterDeps {
  store: Store;
  config: AppConfig;
  push: CounterPush;
  now: () => number;
  botNumber?: () => string | null;
}

export interface CounterRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: () => Promise<Buffer>;
}

function counterKey(config: AppConfig): Buffer {
  // Derivada de secretos que el servidor ya tiene, como la del registro de cuenta.
  return createHash("sha256").update(`zaldo-mostrador|${config.peyWebhookSecret}|${config.whatsappVerifyToken}`).digest();
}

export function counterRef(config: AppConfig, owner: string): string {
  return createHmac("sha256", counterKey(config)).update(owner).digest("hex").slice(0, 12);
}

/** El link de la página del mostrador de ese negocio, o null sin URL pública. */
export function counterLink(config: AppConfig, owner: string): string | null {
  return config.publicBaseUrl ? `${config.publicBaseUrl}/p/${counterRef(config, owner)}` : null;
}

/** El dueño de ese ref, solo si ya tiene su cuenta propia activa. */
export function counterOwner(store: Store, config: AppConfig, ref: string): string | null {
  if (!/^[0-9a-f]{12}$/.test(ref)) return null;
  for (const profile of store.listProfiles()) {
    if (counterRef(config, profile.owner) === ref) return ownBank(store, profile.owner) ? profile.owner : null;
  }
  return null;
}

/** "150", "150.50", "$1,500", "1 500.00" → centavos. */
export function parsePesos(text: string): number | null {
  const clean = text.replace(/[\s$]/g, "").replace(/,(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  return cents > 0 ? cents : null;
}

const hits = new Map<string, number[]>();
/** Envíos que acepta una misma IP en 10 minutos: nadie paga tantas veces seguidas. */
const IP_SENDS = 8;

function ipBlocked(ip: string, now: number): boolean {
  const recent = (hits.get(ip) ?? []).filter((at) => at > now - 10 * 60_000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5_000) hits.clear();
  return recent.length > IP_SENDS;
}

function clientIp(headers: Record<string, string | undefined>): string {
  return (headers["x-forwarded-for"] ?? headers["x-real-ip"] ?? "").split(",")[0]?.trim() || "local";
}

const EXTRA = `<style>
.biz{display:flex;align-items:center;gap:12px;margin:2px 0 18px}
.biz b{font-family:Manrope,Inter,sans-serif;font-size:22px;line-height:1.2}
.amount{font-family:Manrope,Inter,sans-serif;font-size:30px;font-weight:800;text-align:center;letter-spacing:.01em;font-variant-numeric:tabular-nums}
.demo{background:#fff7e6;color:#8a5a00;border-radius:12px;padding:10px 14px;font-size:14px;margin:0 0 16px}
.steps{margin:6px 0 18px;padding-left:20px;color:var(--mute)}.steps li{margin:6px 0}
.big{font-family:Manrope,Inter,sans-serif;font-size:34px;font-weight:800;margin:6px 0 2px;color:var(--ink)}
.cta{margin-top:30px;border-top:1px solid var(--line);padding-top:22px}
.cta b{font-family:Manrope,Inter,sans-serif;font-size:19px;display:block;margin-bottom:4px}
.cta .btn{background:#fff;color:var(--ink);border:1.5px solid var(--ink)}
.legal{font-size:12px;color:var(--mute);margin-top:18px;text-align:center}.legal a{color:var(--mute)}
</style>`;

function reply(status: number, title: string, inner: string): PageReply {
  return { status, type: "text/html; charset=utf-8", body: page(title, EXTRA + inner) };
}

function botOf(deps: { botNumber?: () => string | null }): string {
  return deps.botNumber?.() ?? PUBLIC_BOT;
}

/** «¿Tú también cobras?»: el cierre de cada página que ve quien paga. */
export function alsoCharge(bot: string): string {
  const text = encodeURIComponent("Hola Zaldo, quiero cobrar con CoDi");
  return `<div class="cta"><b>¿Tú también cobras?</b>
<p>Zaldo cobra con CoDi desde WhatsApp: le dices cuánto y a quién, y te avisa cuando cae el dinero, directo en tu cuenta. Empiezas gratis.</p>
<a class="btn" href="https://wa.me/${esc(bot)}?text=${text}">Probar Zaldo gratis</a></div>
<p class="legal"><a href="/terminos.html">Términos</a> · <a href="/privacidad.html">Privacidad</a> · <a href="/ia-responsable.html">IA responsable</a></p>`;
}

function businessName(store: Store, owner: string): string {
  const profile = store.getProfile(owner);
  return (profile.business || profile.name || "").trim() || "Este negocio";
}

interface FormState {
  amount: string;
  phone: string;
  error: string;
}

function form(ref: string, name: string, state: FormState, demo: boolean): string {
  return `${demo ? `<p class="demo">Demo: así ve la página quien paga en un negocio con Zaldo. Aquí no se cobra nada.</p>` : ""}
<div class="biz"><b>${esc(name)}</b></div>
<h1>Paga con CoDi</h1>
<p class="lead">Sin tarjeta y sin comisión para ti: escribe cuánto vas a pagar y tu celular, y te llega la solicitud a la app de tu banco.</p>
${state.error ? `<div class="alert bad" role="alert">${esc(state.error)}</div>` : ""}
<form method="post" action="/p/${esc(ref)}" autocomplete="off" novalidate>
<label>¿Cuánto vas a pagar?
<input class="amount" type="text" name="monto" value="${esc(state.amount)}" inputmode="decimal" placeholder="$0.00" maxlength="14" required autofocus></label>
<label>Tu celular <small>El número con el que usas la app de tu banco. 10 dígitos.</small>
<input type="tel" name="cel" value="${esc(state.phone)}" inputmode="numeric" autocomplete="tel-national" maxlength="16" required></label>
<button type="submit">Mandarme la solicitud CoDi</button>
</form>
<p class="note">Tu celular solo se usa para mandarte esta solicitud. El dinero va de tu banco directo a la cuenta del negocio.</p>`;
}

function sent(name: string, amountCents: number, seconds: number, demo: boolean): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${demo ? `<p class="demo">Demo: no se mandó nada. Con un negocio real, esto es lo que pasa.</p>` : ""}
<h1>Abre la app de tu banco</h1>
<p class="big">${esc(formatMxn(amountCents))}</p>
<p class="lead">Te llegó una solicitud CoDi de <b>${esc(name)}</b>.</p>
<ol class="steps"><li>Abre la notificación o entra a la app de tu banco, en CoDi.</li>
<li>Revisa el monto y acéptala. Tienes ${minutes} minuto${minutes === 1 ? "" : "s"}.</li>
<li>Listo: el negocio recibe el aviso al instante.</li></ol>`;
}

const notFound = (bot: string): PageReply =>
  reply(
    404,
    "Página no disponible",
    `<h1>Esta página no está disponible</h1><p class="lead">El negocio todavía no recibe pagos desde aquí, o el link está mal escrito. Pídele su QR para pagar.</p>${alsoCharge(bot)}`,
  );

/** GET y POST de /p/<ref>. */
export async function handleCounterPage(deps: CounterDeps, request: CounterRequest): Promise<PageReply> {
  const bot = botOf(deps);
  const ref = request.path.slice("/p/".length).toLowerCase();
  const demo = ref === DEMO_REF;
  const owner = demo ? null : counterOwner(deps.store, deps.config, ref);
  if (!demo && !owner) return notFound(bot);
  const name = owner ? businessName(deps.store, owner) : DEMO_NAME;
  const title = `Pagar a ${name}`;

  if (request.method === "GET") return reply(200, title, form(ref, name, { amount: "", phone: "", error: "" }, demo) + alsoCharge(bot));
  if (request.method !== "POST") return { status: 405, type: "text/plain; charset=utf-8", body: "method" };

  const raw = await request.body();
  if (raw.length > 2048) return { status: 413, type: "text/plain; charset=utf-8", body: "too big" };
  const fields = new URLSearchParams(raw.toString("utf8"));
  const state: FormState = {
    amount: (fields.get("monto") ?? "").trim().slice(0, 20),
    phone: (fields.get("cel") ?? "").trim().slice(0, 20),
    error: "",
  };
  const again = (error: string, status = 422) => reply(status, title, form(ref, name, { ...state, error }, demo) + alsoCharge(bot));

  const amountCents = parsePesos(state.amount);
  if (!amountCents) return again("Escribe el monto en pesos, por ejemplo 150 o 89.50.");
  const phone = toTenDigits(state.phone);
  if (!phone) return again("El celular tiene que ser de 10 dígitos.");
  if (demo) return reply(200, title, sent(name, amountCents, 360, true) + alsoCharge(bot));
  if (ipBlocked(clientIp(request.headers), deps.now())) {
    return again("Ya mandaste varias solicitudes. Espera unos minutos o paga con el QR del negocio.", 429);
  }
  const result = await deps.push(owner as string, amountCents, phone);
  if (!result.ok) return again(result.error);
  return reply(200, title, sent(name, amountCents, result.expirationSec, false) + alsoCharge(bot));
}

/** A donde regresa un link de pago: «listo» al terminar, «volver» si se salió sin pagar. */
export function paymentReturnPage(kind: "listo" | "volver", botNumber?: () => string | null): PageReply {
  const bot = botOf({ botNumber });
  return kind === "listo"
    ? reply(
        200,
        "Pago listo",
        `<h1>¡Gracias!</h1><p class="lead">Si completaste el pago, tu banco te lo confirma y al negocio le llega el aviso al instante. Ya puedes cerrar esta página.</p>${alsoCharge(bot)}`,
      )
    : reply(
        200,
        "Pago pendiente",
        `<h1>El pago quedó pendiente</h1><p class="lead">No se te cobró nada. Si quieres pagar, vuelve a abrir el link que te mandaron.</p>${alsoCharge(bot)}`,
      );
}
