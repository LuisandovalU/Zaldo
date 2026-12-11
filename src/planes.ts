/**
 * Los planes de Zaldo y su membresía.
 *
 * Todos los planes traen todo Zaldo: solo cambia cuántos cobros pagados recibe
 * cada quien al mes. Nadie se queda sin cobrar por llegar a su límite: Zaldo
 * solo avisa y ofrece el plan siguiente.
 *
 * La membresía se cobra con el mismo Zaldo. Quien la vende es una persona más
 * de Zaldo (ZALDO_BILLING_OWNER, su WhatsApp): el cobro de la membresía es un
 * cobro CoDi suyo, cae en su cuenta y le llega su «Ya cayó», como a cualquiera.
 * El plan de cada quien no se guarda aparte: sale del libro, del último pago de
 * membresía que hizo su celular.
 */
import { randomInt, randomUUID } from "node:crypto";
import { nextOccurrence, periodRange, shortDate } from "./caja.js";
import { formatMxn } from "./money.js";
import { toTenDigits } from "./phone.js";
import type { Charge, Recurring, Store } from "./store.js";

export type PlanId = "gratis" | "emprendedor" | "negocio" | "ilimitado";

export interface Plan {
  id: PlanId;
  name: string;
  priceCents: number;
  /** Cobros pagados al mes. null: sin tope. */
  quota: number | null;
  perks: string;
}

export const PLANS: Record<PlanId, Plan> = {
  gratis: { id: "gratis", name: "Gratis", priceCents: 0, quota: 30, perks: "30 cobros pagados al mes" },
  emprendedor: {
    id: "emprendedor",
    name: "Emprendedor",
    priceCents: 149_00,
    quota: 300,
    perks: "300 cobros pagados al mes (unos 10 al día)",
  },
  negocio: {
    id: "negocio",
    name: "Negocio",
    priceCents: 399_00,
    quota: 1500,
    perks: "1,500 cobros pagados al mes (unos 50 al día) y el kit de mostrador QR + NFC con envío gratis",
  },
  ilimitado: {
    id: "ilimitado",
    name: "Ilimitado",
    priceCents: 799_00,
    quota: null,
    perks: "cobros sin tope, dos kits de mostrador QR + NFC y atención directa con el equipo",
  },
};

const PAID_PLANS: PlanId[] = ["emprendedor", "negocio", "ilimitado"];

/** Un pago de membresía da 31 días de plan, más unos días de gracia para la renovación. */
const PLAN_DAYS_MS = 35 * 24 * 60 * 60 * 1000;
/** La oferta de un plan («¿te lo mando?») vale este tiempo. */
const OFFER_MS = 15 * 60 * 1000;
/** Lo que tiene quien paga para aceptar la notificación CoDi de su membresía. */
export const MEMBERSHIP_PUSH_SEC = 360;

export function conceptOf(plan: PlanId): string {
  return `Plan ${PLANS[plan].name} de Zaldo`;
}

/** Quién vende las membresías: la persona de Zaldo cuyo celular es ZALDO_BILLING_OWNER. */
export function billingOwner(store: Store, configured: string | null | undefined): string | null {
  const ten = toTenDigits(configured);
  if (!ten) return null;
  // Se usa el mismo identificador con el que ya escribe a Zaldo, para que sus avisos le lleguen a su chat.
  const known = store.listProfiles().find((profile) => toTenDigits(profile.owner) === ten);
  return known?.owner ?? configured!.replace(/\D/g, "");
}

/** El plan de alguien hoy: el de su último pago de membresía de los últimos 35 días; si no, Gratis. */
export function currentPlan(store: Store, owner: string, now: number): { plan: Plan; paidAt: number | null } {
  const phone = toTenDigits(owner);
  if (!phone) return { plan: PLANS.gratis, paidAt: null };
  const last = store
    .listCharges()
    .filter(
      (charge) =>
        !!charge.membership &&
        charge.status === "paid" &&
        charge.payerPhone === phone &&
        charge.paidAt !== null &&
        now - charge.paidAt < PLAN_DAYS_MS,
    )
    .sort((a, b) => (a.paidAt ?? 0) - (b.paidAt ?? 0))
    .pop();
  return last?.membership ? { plan: PLANS[last.membership], paidAt: last.paidAt } : { plan: PLANS.gratis, paidAt: null };
}

/** Cobros pagados este mes (hora de México). Cada pago de un QR fijo cuenta como uno. */
export function paidThisMonth(store: Store, owner: string, now: number): number {
  const start = periodRange("mes", now).start;
  return store
    .listCharges(owner)
    .filter((charge) => charge.status === "paid" && !charge.reusable && !charge.membership && (charge.paidAt ?? 0) >= start)
    .length;
}

function nextPlan(plan: Plan): Plan | null {
  if (plan.id === "gratis") return PLANS.emprendedor;
  if (plan.id === "emprendedor") return PLANS.negocio;
  if (plan.id === "negocio") return PLANS.ilimitado;
  return null;
}

/**
 * Lo que se le agrega al «Ya cayó» justo cuando ese pago lo hace llegar al tope
 * de su plan. Se dice una vez al mes y no corta nada.
 */
export function quotaLine(store: Store, owner: string, now: number): string {
  const { plan } = currentPlan(store, owner, now);
  if (plan.quota === null) return "";
  if (paidThisMonth(store, owner, now) !== plan.quota) return "";
  const next = nextPlan(plan);
  const offer = next
    ? ` Si quieres más, el plan *${next.name}* cuesta ${formatMxn(next.priceCents)} al mes: escríbeme "quiero el plan ${next.name}".`
    : "";
  return `\n\nCon este llegaste a tus ${plan.quota.toLocaleString("es-MX")} cobros del mes del plan ${plan.name}. No te corto ningún cobro.${offer}`;
}

/** Para "¿qué plan tengo?": el plan, lo que lleva y lo que le queda. */
export function planStatusLine(store: Store, owner: string, now: number): string {
  const { plan, paidAt } = currentPlan(store, owner, now);
  const used = paidThisMonth(store, owner, now);
  const usage =
    plan.quota === null
      ? `llevas ${used.toLocaleString("es-MX")} cobros pagados este mes, sin tope`
      : `llevas ${used.toLocaleString("es-MX")} de ${plan.quota.toLocaleString("es-MX")} cobros pagados este mes`;
  const renew = paidAt ? `, pagado el ${shortDate(paidAt)}` : "";
  return `Tu plan es ${plan.name}${renew}: ${usage}.`;
}

const PLAN_WORD = /\bplan(?:es)?\s+(emprendedor|negocio|ilimitado)\b/i;
const WANT_BARE = /^[¿¡\s]*(?:quiero|contratar|contrato|me interesa)\s+(?:el\s+)?(emprendedor|negocio|ilimitado)[\s.!?]*$/i;
const NEGATED = /\b(no\s+quiero|no\s+me\s+interesa|ya\s+no)\b/i;
const CANCEL = /\b(cancela|cancelar|cancelen|quita|quitar|baja|dar(?:me)?\s+de\s+baja|ya\s+no\s+(?:me\s+)?cobres?)\b.*\b(mi\s+plan|el\s+plan|membres[ií]a|suscripci[oó]n)\b/i;
const YES = /^[¿¡\s]*(s[ií]|sip|va|dale|ok|okay|claro|(?:s[ií],?\s*)?m[aá]ndamel[oa]|s[ií],? quiero|adelante|de acuerdo)[\s.!]*$/i;
const NO = /^[¿¡\s]*(no|ahorita no|luego|despu[eé]s|no gracias|mejor no)[\s.!]*$/i;

export type PlanIntent = { kind: "want"; plan: PlanId } | { kind: "cancel" } | { kind: "yes" } | { kind: "no" } | null;

export function planIntent(text: string, offerOpen: boolean): PlanIntent {
  if (CANCEL.test(text)) return { kind: "cancel" };
  if (offerOpen && YES.test(text)) return { kind: "yes" };
  if (offerOpen && NO.test(text)) return { kind: "no" };
  if (NEGATED.test(text)) return null;
  const match = PLAN_WORD.exec(text) ?? WANT_BARE.exec(text);
  const id = match?.[1]?.toLowerCase() as PlanId | undefined;
  return id && PAID_PLANS.includes(id) ? { kind: "want", plan: id } : null;
}

export function offerOpen(store: Store, owner: string, now: number): PlanId | null {
  const offer = store.getProfile(owner).planOffer;
  return offer && now - offer.at < OFFER_MS ? offer.plan : null;
}

export function offerText(plan: Plan, current: Plan): string {
  const already = current.id === plan.id ? ` Ya tienes este plan; si lo pides, sumo otro mes.` : "";
  return `El plan *${plan.name}* cuesta *${formatMxn(plan.priceCents)} al mes* e incluye ${plan.perks}. Te mando la notificación CoDi a la app de tu banco y se renueva sola cada mes; la cancelas cuando quieras.${already} ¿Te la mando?`;
}

function newNumRef(store: Store): string {
  const used = store.usedNumRefs();
  for (;;) {
    const ref = String(randomInt(1_000_000, 10_000_000));
    if (!used.has(ref)) return ref;
  }
}

/** El cobro de la membresía, apartado en el libro de quien la vende, listo para mandarse por CoDi. */
export function membershipCharge(
  store: Store,
  seller: string,
  buyer: { owner: string; name: string | null; phone: string },
  plan: PlanId,
  now: number,
): Charge {
  const charge: Charge = {
    id: randomUUID(),
    owner: seller,
    payerName: buyer.name || buyer.phone,
    payerPhone: buyer.phone,
    amountCents: PLANS[plan].priceCents,
    concept: conceptOf(plan),
    method: "push",
    status: "pending",
    numRef: newNumRef(store),
    peyTransactionId: null,
    peyExternalId: null,
    linkUrl: null,
    createdAt: now,
    confirmBy: now,
    expiresAt: now + MEMBERSHIP_PUSH_SEC * 1000,
    paidAt: null,
    expiryNotified: false,
    paidNoticeSent: false,
    membership: plan,
  };
  store.insertCharge(charge);
  return charge;
}

/**
 * Un pago de membresía cayó: queda el cobro recurrente de cada mes (si no
 * estaba ya) y se apaga el de otro plan que tuviera esa persona. Devuelve el
 * aviso para quien pagó, a su propio chat.
 */
export function activateMembership(store: Store, paid: Charge, now: number): { owner: string; text: string } | null {
  if (!paid.membership || !paid.payerPhone) return null;
  const plan = PLANS[paid.membership];
  const mine = store
    .listRecurrings(paid.owner)
    .filter((item) => item.active && item.membership && item.payerPhone === paid.payerPhone);
  for (const other of mine.filter((item) => item.membership !== paid.membership)) {
    store.upsertRecurring({ ...other, active: false });
  }
  const same = mine.find((item) => item.membership === paid.membership);
  const nextAt = nextOccurrence(paid.paidAt ?? now, "mensual");
  if (!same) {
    const recurring: Recurring = {
      id: randomUUID(),
      owner: paid.owner,
      payerName: paid.payerName,
      payerPhone: paid.payerPhone,
      amountCents: paid.amountCents,
      concept: paid.concept,
      every: "mensual",
      nextAt,
      active: true,
      createdAt: now,
      lastChargeId: paid.id,
      missed: 0,
      membership: paid.membership,
    };
    store.upsertRecurring(recurring);
  }
  const buyer = store.listProfiles().find((profile) => toTenDigits(profile.owner) === paid.payerPhone);
  const to = buyer?.owner ?? paid.payerPhone;
  const quota = plan.quota === null ? "cobros sin tope" : `${plan.quota.toLocaleString("es-MX")} cobros pagados al mes`;
  const text = `¡Listo! Ya tienes el plan *${plan.name}*: ${quota}. Se renueva solo el ${shortDate(same?.nextAt ?? nextAt)}; para cancelarlo dime "cancela mi plan".`;
  return { owner: to, text };
}

/** "Cancela mi plan": se apaga la renovación. El mes pagado se respeta. */
export function cancelMembership(store: Store, seller: string | null, owner: string, now: number): string {
  const phone = toTenDigits(owner);
  const active = seller
    ? store.listRecurrings(seller).filter((item) => item.active && item.membership && item.payerPhone === phone)
    : [];
  const { plan, paidAt } = currentPlan(store, owner, now);
  if (!active.length) {
    return plan.id === "gratis"
      ? "Estás en el plan Gratis: no hay nada que cancelar."
      : `Tu plan ${plan.name} ya no se renueva. Sigue activo hasta el ${shortDate((paidAt ?? now) + PLAN_DAYS_MS)}.`;
  }
  for (const item of active) store.upsertRecurring({ ...item, active: false });
  const until = paidAt ? ` Lo que ya pagaste sigue hasta el ${shortDate(paidAt + PLAN_DAYS_MS)};` : "";
  return `Listo, ya no te cobro el plan ${plan.name}.${until} después sigues en Gratis, con 30 cobros pagados al mes.`;
}
