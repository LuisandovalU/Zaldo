/**
 * Cómo se entra al panel: el link de un solo uso que manda el bot y la sesión
 * de 30 días que abre. Aparte de src/panel/index.ts para que flows.ts lo use
 * sin importar el panel entero.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { Profile, Store } from "../store.js";

/** Lo que dura el link que manda el bot, y la sesión que se abre con él. */
export const PANEL_LINK_TTL_MS = 30 * 60 * 1000;
export const PANEL_SESSION_MS = 30 * 24 * 60 * 60 * 1000;

interface Book {
  store: Store;
  config: AppConfig;
}

/* ── Firmas ─────────────────────────────────────────────────────────── */

type Purpose = "link" | "sesion" | "bocina";

function key(config: AppConfig, purpose: Purpose): Buffer {
  // Derivada de secretos que el servidor ya tiene, como las de /cuenta y /p/.
  return createHash("sha256")
    .update(`zaldo-panel-${purpose}|${config.peyWebhookSecret}|${config.whatsappVerifyToken}`)
    .digest();
}

function sign(config: AppConfig, purpose: Purpose, data: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  const mac = createHmac("sha256", key(config, purpose)).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

function verify(config: AppConfig, purpose: Purpose, token: string): Record<string, unknown> | null {
  const [payload, mac, extra] = String(token || "").split(".");
  if (!payload || !mac || extra !== undefined || payload.length > 600) return null;
  const expected = createHmac("sha256", key(config, purpose)).update(payload).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** El link que el bot le manda a esa persona, y solo a ella. */
export function panelLink(config: AppConfig, owner: string, now: number): string | null {
  if (!config.publicBaseUrl) return null;
  const token = sign(config, "link", { o: owner, e: now + PANEL_LINK_TTL_MS, n: randomBytes(9).toString("base64url") });
  return `${config.publicBaseUrl}/panel#t=${token}`;
}

export function epochOf(profile: Profile): number {
  return profile.panel?.epoch ?? 0;
}

/** Cambia el link de un solo uso por una sesión. null: vencido, ya usado o falso. */
export function openSession(deps: Book, token: string, now: number): { session: string; exp: number } | null {
  const data = verify(deps.config, "link", token);
  if (!data || typeof data.o !== "string" || typeof data.n !== "string" || typeof data.e !== "number") return null;
  if (data.e < now) return null;
  if (deps.store.claim(`panel:${data.n}`) === "skip") return null;
  deps.store.complete(`panel:${data.n}`);
  const exp = now + PANEL_SESSION_MS;
  const epoch = epochOf(deps.store.getProfile(data.o));
  return { session: sign(deps.config, "sesion", { o: data.o, e: exp, p: epoch }), exp };
}

/** De quién es esta sesión, si sigue valiendo. */
export function sessionOwner(deps: Book, header: string | undefined, now: number): string | null {
  const given = String(header || "");
  const token = given.startsWith("Bearer ") ? given.slice(7).trim() : "";
  const data = verify(deps.config, "sesion", token);
  if (!data || typeof data.o !== "string" || typeof data.e !== "number" || typeof data.p !== "number") return null;
  if (data.e < now) return null;
  if (data.p !== epochOf(deps.store.getProfile(data.o))) return null;
  return data.o;
}

/* ── La bocina del mostrador ────────────────────────────────────────── */

/** Lo que vale el link de la bocina: la pantalla del mostrador se deja prendida meses. */
export const BOCINA_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * El link de la Bocina Zaldo: abre en cualquier celular viejo del mostrador
 * una pantalla que suena cuando cae un pago. Solo ve montos y horas, nada de
 * clientes ni conceptos, y deja de valer con «cerrar en todos lados».
 */
export function bocinaLink(deps: Book, owner: string, now: number): string | null {
  if (!deps.config.publicBaseUrl) return null;
  const epoch = epochOf(deps.store.getProfile(owner));
  const token = sign(deps.config, "bocina", { o: owner, e: now + BOCINA_MS, p: epoch, n: randomBytes(6).toString("base64url") });
  return `${deps.config.publicBaseUrl}/bocina#k=${token}`;
}

/** De quién es esta bocina, si su link sigue valiendo. */
export function bocinaOwner(deps: Book, header: string | undefined, now: number): string | null {
  const given = String(header || "");
  const token = given.startsWith("Bearer ") ? given.slice(7).trim() : "";
  const data = verify(deps.config, "bocina", token);
  if (!data || typeof data.o !== "string" || typeof data.e !== "number" || typeof data.p !== "number") return null;
  if (data.e < now) return null;
  if (data.p !== epochOf(deps.store.getProfile(data.o))) return null;
  return data.o;
}
