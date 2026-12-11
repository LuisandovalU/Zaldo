import assert from "node:assert/strict";
import test from "node:test";
import type { Completer } from "../src/agent.js";
import type { AppConfig } from "../src/config.js";
import { ackInbound, applyPeyEvent, counterPush, handleInbound, takeExpired, type FlowDeps, type PeyPort } from "../src/flows.js";
import type { Outbound } from "../src/inbound.js";
import { counterLink, counterRef, handleCounterPage, parsePesos, paymentReturnPage, type CounterDeps } from "../src/mostrador.js";
import { memoryStore, type Store } from "../src/store.js";

const SELLER = "5215522222222";
const NOW = Date.parse("2026-12-10T18:00:00.000Z");

const never: Completer = async () => {
  throw new Error("el modelo no debió participar");
};

function config(): AppConfig {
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
  };
}

interface FakePey extends PeyPort {
  pushes: { phone: string; amountCents: number; concept: string; bankAccountId?: string | null }[];
}

function fakePey(): FakePey {
  return {
    pushes: [],
    async push(input) {
      this.pushes.push({ phone: input.phone, amountCents: input.amountCents, concept: input.concept, bankAccountId: input.bankAccountId });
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

let clock = NOW;
let seq = 0;

function flow(store: Store, pey: PeyPort): FlowDeps {
  clock = NOW;
  return { store, config: config(), pey, complete: never, transcribe: async () => "", now: () => clock };
}

function counterDeps(deps: FlowDeps): CounterDeps {
  return {
    store: deps.store,
    config: deps.config,
    now: deps.now,
    botNumber: () => "5215599999999",
    push: (owner, amountCents, phone) => counterPush(deps, owner, amountCents, phone),
  };
}

function activeSeller(store: Store): void {
  store.setProfile({
    ...store.getProfile(SELLER),
    business: "La Esquina",
    bank: { id: "ba_1", last4: "1234", holder: "Ana", status: "ACTIVE", error: null, registeredAt: NOW },
  });
}

function post(path: string, form: Record<string, string>, ip = "1.1.1.1") {
  const body = Buffer.from(new URLSearchParams(form).toString());
  return { method: "POST", path, headers: { "x-forwarded-for": ip }, body: async () => body };
}

function get(path: string) {
  return { method: "GET", path, headers: {}, body: async () => Buffer.alloc(0) };
}

async function say(deps: FlowDeps, text: string): Promise<Outbound[]> {
  const messageId = `m${++seq}`;
  const handled = await handleInbound(deps, { type: "text", owner: SELLER, messageId, text });
  if (handled.claimed) ackInbound(deps.store, messageId);
  return handled.messages;
}

function textOf(messages: Outbound[]): string {
  const item = messages[0];
  return !item ? "" : item.kind === "image" ? item.caption : item.text;
}

test("parsePesos entiende cómo escribe la gente un monto", () => {
  assert.equal(parsePesos("150"), 15_000);
  assert.equal(parsePesos("$1,500.50"), 150_050);
  assert.equal(parsePesos("89,50"), 8_950);
  assert.equal(parsePesos(" 1 200 "), 120_000);
  assert.equal(parsePesos("0"), null);
  assert.equal(parsePesos("abc"), null);
  assert.equal(parsePesos("-5"), null);
});

test("la página del mostrador manda el CoDi a quien paga y el dinero va a la cuenta del negocio", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  activeSeller(store);
  const ref = counterRef(deps.config, SELLER);
  const path = `/p/${ref}`;

  const page = await handleCounterPage(counterDeps(deps), get(path));
  assert.equal(page.status, 200);
  assert.ok(page.body.includes("La Esquina"));
  assert.ok(page.body.includes("¿Tú también cobras?"));

  const done = await handleCounterPage(counterDeps(deps), post(path, { monto: "$85.50", cel: "55 1234 5678" }));
  assert.equal(done.status, 200);
  assert.ok(done.body.includes("Abre la app de tu banco"));
  assert.ok(done.body.includes("$85.50"));
  assert.deepEqual(pey.pushes, [{ phone: "5512345678", amountCents: 8_550, concept: "Pago en mostrador", bankAccountId: "ba_1" }]);

  // Cuando lo paga, a quien cobra le llega su «Ya cayó».
  const charge = store.listCharges(SELLER)[0];
  assert.equal(charge?.counter, true);
  const notice = applyPeyEvent(store, { type: "codi.pn.payment_received", metadata: { chargeId: charge?.id } }, NOW);
  assert.equal(notice?.owner, SELLER);
  assert.ok((notice?.text ?? "").includes("Ya cayó: $85.50"));
});

test("sin cuenta propia activa la página no existe: nada cae en la cuenta de pruebas", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  store.setProfile({ ...store.getProfile(SELLER), business: "La Esquina" });
  const path = `/p/${counterRef(deps.config, SELLER)}`;
  assert.equal((await handleCounterPage(counterDeps(deps), get(path))).status, 404);
  assert.equal((await handleCounterPage(counterDeps(deps), post(path, { monto: "50", cel: "5512345678" }))).status, 404);
  assert.equal((await handleCounterPage(counterDeps(deps), get("/p/000000000000"))).status, 404);
  assert.equal(pey.pushes.length, 0);
});

test("la página frena datos malos, celulares insistentes y ráfagas", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  activeSeller(store);
  const path = `/p/${counterRef(deps.config, SELLER)}`;
  const c = counterDeps(deps);

  assert.ok((await handleCounterPage(c, post(path, { monto: "nada", cel: "5512345678" }))).body.includes("Escribe el monto"));
  assert.ok((await handleCounterPage(c, post(path, { monto: "50", cel: "123" }))).body.includes("10 dígitos"));
  assert.equal(pey.pushes.length, 0);

  // Un mismo celular: tres sin pagar y ya no se le manda otra.
  for (let i = 0; i < 3; i++) await handleCounterPage(c, post(path, { monto: "50", cel: "5512345678" }, `2.2.2.${i}`));
  const fourth = await handleCounterPage(c, post(path, { monto: "50", cel: "5512345678" }, "2.2.2.9"));
  assert.ok(fourth.body.includes("varias solicitudes sin pagar"));
  assert.equal(pey.pushes.length, 3);

  // Una misma IP: a la novena en 10 minutos se frena.
  let last = "";
  for (let i = 0; i < 9; i++) last = (await handleCounterPage(c, post(path, { monto: "10", cel: `55000000${10 + i}` }, "3.3.3.3"))).body;
  assert.ok(last.includes("Ya mandaste varias solicitudes"));

  // El tope del día del negocio también cuenta aquí.
  const big = await handleCounterPage(c, post(path, { monto: "9000", cel: "5587654321" }, "4.4.4.4"));
  assert.ok(big.body.includes("tope de cobros de hoy"));
});

test("una solicitud del mostrador que vence no le llega como aviso a quien cobra", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  activeSeller(store);
  const result = await counterPush(deps, SELLER, 5_000, "5512345678");
  assert.equal(result.ok, true);
  const expired = takeExpired(store, NOW + 10 * 60_000);
  assert.deepEqual(expired, []);
  assert.equal(store.listCharges(SELLER)[0]?.status, "expired");
});

test("la demo pública no cobra nada", async () => {
  const store = memoryStore();
  const pey = fakePey();
  const deps = flow(store, pey);
  const page = await handleCounterPage(counterDeps(deps), get("/p/demo"));
  assert.equal(page.status, 200);
  assert.ok(page.body.includes("Aquí no se cobra nada"));
  const done = await handleCounterPage(counterDeps(deps), post("/p/demo", { monto: "120", cel: "5512345678" }));
  assert.ok(done.body.includes("no se mandó nada"));
  assert.equal(pey.pushes.length, 0);
  assert.equal(store.listCharges().length, 0);
});

test("«mi página de mostrador» le da su link a quien ya tiene cuenta activa", async () => {
  const store = memoryStore();
  const deps = flow(store, fakePey());
  const before = textOf(await say(deps, "pásame mi página de mostrador"));
  assert.ok(before.includes('"registrar mi cuenta"'));
  activeSeller(store);
  const after = textOf(await say(deps, "cuál es el link para el NFC"));
  assert.ok(after.includes(counterLink(deps.config, SELLER) ?? "nope"));
});

test("las páginas de regreso del link de pago ya no prometen un aviso que no llega", () => {
  const ok = paymentReturnPage("listo", () => "5215599999999");
  assert.ok(ok.body.includes("al negocio le llega el aviso"));
  assert.ok(!ok.body.includes("Zaldo te avisa por WhatsApp"));
  assert.ok(ok.body.includes("wa.me/5215599999999"));
  assert.ok(paymentReturnPage("volver").body.includes("No se te cobró nada"));
});
