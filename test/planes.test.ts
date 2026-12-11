import assert from "node:assert/strict";
import test from "node:test";
import type { Completer } from "../src/agent.js";
import type { AppConfig } from "../src/config.js";
import { ackInbound, applyPeyEvent, handleInbound, runRecurring, type FlowDeps, type PeyPort } from "../src/flows.js";
import type { Outbound } from "../src/inbound.js";
import { currentPlan, paidThisMonth, planIntent, quotaLine } from "../src/planes.js";
import { memoryStore, type Charge, type Store } from "../src/store.js";

const BUYER = "5215511111111";
const SELLER = "5215522222222";
const NOW = Date.parse("2026-12-10T18:00:00.000Z"); // jueves 10 dic, 12:00 en CDMX
const DAY = 24 * 3_600_000;

const never: Completer = async () => {
  throw new Error("el modelo no debió participar");
};

function config(over: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    openRouterKey: "test",
    openRouterModel: "test",
    transcribeModel: "test",
    peyKey: "test",
    peyWebhookSecret: "whsec_dGVzdA==",
    peyApiBase: "https://api.pey.mx",
    whatsappToken: "test",
    whatsappPhoneNumberId: "1",
    whatsappAppSecret: "appsecret",
    whatsappVerifyToken: "zaldo",
    allowedPhones: [],
    dailyCapCents: 500_000,
    publicBaseUrl: "https://zaldo.example",
    dataPath: "./data/zaldo.json",
    pushExpirationSec: 360,
    qrExpirationSec: 3600,
    confirmWindowMs: 15 * 60_000,
    ...over,
  };
}

interface FakePey extends PeyPort {
  pushes: { phone: string; amountCents: number; concept: string }[];
}

function fakePey(): FakePey {
  return {
    pushes: [],
    async push(input) {
      this.pushes.push({ phone: input.phone, amountCents: input.amountCents, concept: input.concept });
      return { transactionId: `txn_${this.pushes.length}`, codiId: "codi" };
    },
    async qr() {
      return { id: "idc_1", qrString: "{}" };
    },
    async link() {
      return { id: "link_1", url: "https://app.mipey.mx/payment-link/x" };
    },
  };
}

let seq = 0;
let clock = NOW;

function flow(store: Store, pey: PeyPort, over: Partial<AppConfig> = {}): FlowDeps {
  clock = NOW;
  return {
    store,
    config: config(over),
    pey,
    complete: never,
    transcribe: async () => "",
    now: () => clock,
    renderQr: async () => Buffer.from("qr"),
  };
}

async function say(deps: FlowDeps, text: string, owner = BUYER): Promise<Outbound[]> {
  const messageId = `p${++seq}`;
  const handled = await handleInbound(deps, { type: "text", owner, messageId, text });
  if (handled.claimed) ackInbound(deps.store, messageId);
  return handled.messages;
}

function textOf(messages: Outbound[], index = 0): string {
  const item = messages[index];
  if (!item) return "";
  return item.kind === "image" ? item.caption : item.text;
}

function has(actual: string, piece: string): void {
  assert.equal(actual.includes(piece) ? piece : actual, piece);
}

function paidCharge(owner: string, index: number, paidAt: number): Charge {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    owner,
    payerName: "Ana",
    payerPhone: null,
    amountCents: 100_00,
    concept: "",
    method: "qr",
    status: "paid",
    numRef: String(1_000_000 + index),
    peyTransactionId: null,
    peyExternalId: null,
    linkUrl: null,
    createdAt: paidAt,
    confirmBy: paidAt,
    expiresAt: null,
    paidAt,
    expiryNotified: false,
    paidNoticeSent: true,
  };
}

test("se entiende qué plan pide, el sí a la oferta y la cancelación", () => {
  assert.deepEqual(planIntent("Quiero el plan Emprendedor", false), { kind: "want", plan: "emprendedor" });
  assert.deepEqual(planIntent("quiero el plan negocio", false), { kind: "want", plan: "negocio" });
  assert.deepEqual(planIntent("Plan Ilimitado", false), { kind: "want", plan: "ilimitado" });
  assert.deepEqual(planIntent("quiero ilimitado", false), { kind: "want", plan: "ilimitado" });
  assert.equal(planIntent("no quiero el plan negocio", false), null);
  assert.equal(planIntent("cobra 150", false), null);
  // Un "sí" solo vale si hay una oferta de plan abierta.
  assert.equal(planIntent("sí", false), null);
  assert.deepEqual(planIntent("Sí, mándamela", true), { kind: "yes" });
  assert.deepEqual(planIntent("Ahorita no", true), { kind: "no" });
  assert.deepEqual(planIntent("cancela mi plan", false), { kind: "cancel" });
});

test("sin cuenta que venda membresías, Zaldo anota el plan y no cobra nada", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  const out = await say(deps, "Quiero el plan Negocio");
  has(textOf(out), "Te anoto para el plan *Negocio*");
  assert.equal(pey.pushes.length, 0);
  assert.equal(store.getProfile(BUYER).planWanted?.plan, "negocio");
});

test("la membresía se cobra con el mismo Zaldo: oferta, sí, cobro CoDi, «Ya cayó» y plan activo", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey, { billingOwner: SELLER });

  const offer = await say(deps, "Quiero el plan Negocio");
  assert.equal(offer[0]?.kind, "choice");
  has(textOf(offer), "*$399.00 al mes*");
  assert.equal(pey.pushes.length, 0, "ofrecer no cobra");

  const sent = await say(deps, "Sí, mándamela");
  has(textOf(sent), "te llega la notificación CoDi por *$399.00*");
  // A quien vende le llega su aviso, a su propio chat.
  assert.equal(sent[1]?.to, SELLER);
  has(textOf(sent, 1), "pidió el plan Negocio");
  assert.deepEqual(pey.pushes, [{ phone: "5511111111", amountCents: 399_00, concept: "Plan Negocio de Zaldo" }]);

  // El cobro es de quien vende: cae en su cuenta y no gasta su tope.
  const charge = store.listCharges(SELLER)[0];
  assert.equal(charge?.membership, "negocio");
  assert.equal(store.confirmedCentsSince(SELLER, 0), 0);
  assert.equal(currentPlan(store, BUYER, clock).plan.id, "gratis", "sin pagar todavía no hay plan");

  clock += 60_000;
  const notice = applyPeyEvent(store, { type: "codi.pn.payment_received", metadata: { chargeId: charge?.id } }, clock);
  assert.equal(notice?.owner, SELLER);
  has(notice?.text ?? "", "Ya cayó: $399.00");
  assert.equal(notice?.also?.[0]?.owner, BUYER);
  has(notice?.also?.[0]?.text ?? "", "Ya tienes el plan *Negocio*");
  assert.equal(currentPlan(store, BUYER, clock).plan.id, "negocio");

  // Queda la renovación de cada mes, en el libro de quien vende.
  const renewal = store.listRecurrings(SELLER).filter((item) => item.active);
  assert.equal(renewal.length, 1);
  assert.equal(renewal[0]?.membership, "negocio");

  // Al mes, la renovación sale sola y sigue siendo membresía.
  clock = (renewal[0]?.nextAt ?? 0) + 1;
  await runRecurring(deps);
  const again = store.listCharges(SELLER).at(-1);
  assert.equal(again?.membership, "negocio");
  assert.equal(pey.pushes.length, 2);

  // "Cancela mi plan" apaga la renovación.
  const cancelled = await say(deps, "cancela mi plan");
  has(textOf(cancelled), "ya no te cobro el plan Negocio");
  assert.equal(store.listRecurrings(SELLER).filter((item) => item.active).length, 0);
});

test("al llegar a su límite, el «Ya cayó» lo avisa una vez y no corta nada", async () => {
  const store = memoryStore();
  for (let index = 0; index < 29; index++) store.insertCharge(paidCharge(BUYER, index, NOW - DAY));
  assert.equal(paidThisMonth(store, BUYER, NOW), 29);
  assert.equal(quotaLine(store, BUYER, NOW), "");

  const pending: Charge = { ...paidCharge(BUYER, 99, NOW), status: "pending", paidAt: null, paidNoticeSent: false };
  store.insertCharge(pending);
  const notice = applyPeyEvent(store, { type: "codi.pn.payment_received", metadata: { chargeId: pending.id } }, NOW);
  has(notice?.text ?? "", "llegaste a tus 30 cobros del mes del plan Gratis. No te corto ningún cobro.");
  has(notice?.text ?? "", 'escríbeme "quiero el plan Emprendedor"');

  // El siguiente pago ya no repite el aviso.
  const next: Charge = { ...paidCharge(BUYER, 100, NOW), status: "pending", paidAt: null, paidNoticeSent: false };
  store.insertCharge(next);
  const after = applyPeyEvent(store, { type: "codi.pn.payment_received", metadata: { chargeId: next.id } }, NOW);
  assert.equal((after?.text ?? "").includes("llegaste"), false);
});
