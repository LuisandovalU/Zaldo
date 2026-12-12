/**
 * El verificador de comprobantes: "¿esta captura es de un pago real?". El
 * veredicto lo dan pey y el libro, nunca la imagen sola.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cepGuide, cepInstitutionByClabePrefix, cepInstitutionByName, type CepQuery } from "../src/cep.js";
import { bankName, parseReading, verifyReceipt, type ReceiptReading } from "../src/comprobante.js";
import type { AppConfig } from "../src/config.js";
import { _resetReceiptLimits, ackInbound, handleInbound, type FlowDeps, type PeyPort } from "../src/flows.js";
import type { Outbound } from "../src/inbound.js";
import { parseTransaction, type PeyTransaction, type PeyTransactionPage } from "../src/pey.js";
import { memoryStore, type Charge, type Store } from "../src/store.js";
import { withOwnAccount } from "./cuentaPropia.js";

const OWNER = "5215511111111";
const NOW = Date.parse("2026-12-11T20:00:00.000Z"); // viernes 11 dic, 14:00 en CDMX
const MIN = 60_000;
const HOUR = 60 * MIN;

function starts(actual: string, prefix: string): void {
  assert.equal(actual.slice(0, prefix.length), prefix);
}

function reading(over: Partial<ReceiptReading> = {}): ReceiptReading {
  return {
    isReceipt: true,
    amountCents: 35_000,
    date: "2026-12-11",
    time: "13:30",
    trackingKey: "MBAN01002612110000123",
    fromBank: "BBVA",
    toBank: "Nu",
    toAccountLast4: null,
    doubts: [],
    ...over,
  };
}

function tx(id: string, amountCents: number, over: Partial<PeyTransaction> = {}): PeyTransaction {
  return {
    id,
    status: "PAID",
    amountCents,
    breakdown: null,
    currency: "MXN",
    paymentMethod: "CODI",
    payableType: "API_CODI_QR",
    payableId: null,
    description: null,
    applicationFeeCents: 0,
    dateCreated: NOW - 31 * MIN,
    datePaid: NOW - 30 * MIN,
    chargeId: null,
    ...over,
  };
}

function charge(over: Partial<Charge> = {}): Charge {
  return {
    id: `c-${Math.random()}`,
    owner: OWNER,
    payerName: "Ana",
    payerPhone: "5522223333",
    amountCents: 35_000,
    concept: "Uñas",
    method: "push",
    status: "pending",
    numRef: null,
    peyTransactionId: null,
    peyExternalId: null,
    linkUrl: null,
    createdAt: NOW - 20 * MIN,
    confirmBy: NOW,
    expiresAt: null,
    paidAt: null,
    expiryNotified: false,
    paidNoticeSent: false,
    ...over,
  };
}

function verify(store: Store, read: ReceiptReading | null, payments: PeyTransaction[] = [], ownLast4: string | null = "1111") {
  return verifyReceipt({ store, owner: OWNER, reading: read, payments, ownLast4, now: NOW, payerLabel: (c) => `a ${c.payerName}` });
}

test("lo que dice el modelo se revisa: montos, fechas, claves y dudas con la forma esperada", () => {
  const parsed = parseReading(
    'Aquí va: {"isReceipt": true, "amount": "1,250.50", "date": "2026-12-11", "time": "9:05", "trackingKey": "mban 0100-2612", "fromBank": "BBVA", "toBank": "*Nu*", "toAccountLast4": "****4321", "doubts": ["las letras del monto se ven distintas", 3, "<b>raro</b>"]}',
  );
  assert.deepEqual(parsed, {
    isReceipt: true,
    amountCents: 125_050,
    date: "2026-12-11",
    time: "09:05",
    trackingKey: "MBAN01002612",
    fromBank: "BBVA",
    toBank: "Nu",
    toAccountLast4: "4321",
    doubts: ["las letras del monto se ven distintas", "b raro /b"],
  });
  assert.equal(parseReading("no es json"), null);
  assert.equal(parseReading('{"isReceipt": true, "amount": -5}')?.amountCents, null);
  assert.equal(bankName("40012"), "BBVA");
  assert.equal(bankName("90638"), "Nu");
  assert.equal(bankName("99999"), null);
});

test("de pey se guardan la clave de rastreo, el banco y solo el final de la cuenta de quien pagó", () => {
  const parsed = parseTransaction({
    id: "T1",
    status: "PAID",
    amount: 350,
    metadata: { clabe: "012180015555554321", bankCode: 40012, accountType: 40, trackingKey: "MBAN01002612110000123", externalMetadata: { chargeId: "c1" } },
  });
  assert.equal(parsed?.trackingKey, "MBAN01002612110000123");
  assert.equal(parsed?.payerBankCode, "40012");
  assert.equal(parsed?.payerClabeLast4, "4321");
  assert.equal(parsed?.chargeId, "c1");
  assert.equal(JSON.stringify(parsed).includes("012180015555554321"), false);
});

test("sí cayó: la clave de rastreo está en pey, con el mismo monto", () => {
  const verdict = verify(memoryStore(), reading(), [tx("T1", 35_000, { trackingKey: "MBAN01002612110000123", payerBankCode: "40012", payerClabeLast4: "4321" })]);
  assert.equal(verdict.kind, "real");
  starts(verdict.text, "*Sí cayó.* Ese pago de *$350.00* ya está en tu cuenta: lo confirmó CoDi el 11 dic a las 13:30, desde BBVA (cuenta terminada en 4321), clave de rastreo MBAN01002612110000123.");
});

test("captura alterada: la clave es de un pago real, pero de otro monto", () => {
  const verdict = verify(memoryStore(), reading({ amountCents: 350_000 }), [tx("T1", 35_000, { trackingKey: "MBAN01002612110000123" })]);
  assert.equal(verdict.kind, "alterado");
  starts(verdict.text, "*Ojo, la captura está alterada.* Esa clave de rastreo sí es de un pago que cayó, pero de *$350.00*, no de $3,500.00.");
});

test("sin clave que cruzar, el mismo monto a la misma hora cuenta, y se avisa si la clave no es la del pago", () => {
  const byAmount = verify(memoryStore(), reading({ trackingKey: null }), [tx("T1", 35_000)]);
  assert.equal(byAmount.kind, "real");
  assert.match(byAmount.text, /Lo crucé por monto y hora\.$/);
  const otherKey = verify(memoryStore(), reading(), [tx("T1", 35_000, { trackingKey: "OTRACLAVE123456" })]);
  assert.equal(otherKey.kind, "real");
  assert.match(otherKey.text, /puede ser de otro cliente que pagó lo mismo\.$/);
  // Dos pagos iguales a la misma hora: no se adivina cuál.
  const twins = verify(memoryStore(), reading({ trackingKey: null }), [tx("T1", 35_000), tx("T2", 35_000)]);
  assert.equal(twins.kind, "sin_confirmar");
});

test("todavía no cae: el monto es el de un cobro que CoDi aún no marca como pagado", () => {
  const store = memoryStore();
  store.insertCharge(charge());
  const verdict = verify(store, reading({ trackingKey: null }));
  assert.equal(verdict.kind, "pendiente");
  assert.equal(
    verdict.text,
    "*Todavía no cae.* Esa captura dice $350.00, y tu cobro de *$350.00* a Ana sigue *sin pagarse* según CoDi. No entregues nada hasta que te avise «Ya cayó».",
  );
  // Si el libro ya lo tiene pagado, es real.
  const paid = memoryStore();
  paid.insertCharge(charge({ status: "paid", paidAt: NOW - 25 * MIN }));
  assert.equal(verify(paid, reading({ trackingKey: null })).kind, "real");
});

test("no pasó por Zaldo: dice qué leyó, las señales raras y cómo comprobarlo, sin darlo por bueno", () => {
  const verdict = verify(
    memoryStore(),
    reading({ date: "2026-12-12", time: "18:00", trackingKey: null, toAccountLast4: "9876", doubts: ["el monto tiene otra letra"] }),
  );
  assert.equal(verdict.kind, "sin_confirmar");
  assert.equal(
    verdict.text,
    [
      "*No lo puedo confirmar desde aquí:* ese pago no pasó por tus cobros de Zaldo.",
      "Lo que leí: $350.00 · BBVA → Nu · 12 dic a las 18:00 · cuenta que recibe terminada en 9876.",
      "",
      // Sin clave a la vista no es señal de nada: Mercado Pago, Nu y otras la dejan en el detalle.
      "Señales raras: la fecha u hora es posterior a este momento; la cuenta que recibe termina en 9876 y la tuya en 1111; el monto tiene otra letra.",
      "",
      "Compruébalo en el CEP de Banxico, toma un minuto: banxico.org.mx/cep",
      "• Fecha de operación: 12-12-2026",
      "• Clave de rastreo: la que diga el comprobante (pídesela a quien pagó)",
      "• Institución emisora: BBVA MEXICO",
      "• Institución receptora: NUBANK",
      "• Cuenta beneficiaria: tu CLABE (la que termina en 1111)",
      "• Monto: 350.00",
      "Si Banxico dice que no encontró la operación, ese pago de $350.00 no existe: no entregues.",
    ].join("\n"),
  );
  assert.equal(verify(memoryStore(), { ...reading(), isReceipt: false }).kind, "no_es");
  assert.equal(verify(memoryStore(), reading({ amountCents: null })).kind, "no_es");
  assert.equal(verify(memoryStore(), null).kind, "no_es");
});

test("la guía del CEP usa los nombres del formulario de Banxico", () => {
  // Como lo escriben las apps y la gente, al nombre exacto del catálogo del CEP.
  const names: [string, string | null][] = [
    ["BBVA México", "BBVA MEXICO"],
    ["Bancomer", "BBVA MEXICO"],
    ["Citibanamex", "BANAMEX"],
    ["Nu", "NUBANK"],
    ["Nu México", "NUBANK"],
    ["Mercado Pago", "Mercado Pago W"],
    ["Spin by OXXO", "SPIN BY OXXO"],
    ["Banco Azteca", "AZTECA"],
    ["BanCoppel", "BANCOPPEL"],
    ["Banorte", "BANORTE"],
    ["Santander", "SANTANDER"],
    ["Hey Banco", "HEY BANCO"],
    ["Banco del Bienestar", "BaBien"],
    ["Inbursa", "INBURSA"],
    ["Banco Inventado", null],
    ["", null],
  ];
  for (const [name, expected] of names) assert.equal(cepInstitutionByName(name), expected, name);
  // La CLABE dice su banco en sus 3 primeros dígitos.
  assert.equal(cepInstitutionByClabePrefix("072"), "BANORTE");
  assert.equal(cepInstitutionByClabePrefix("012"), "BBVA MEXICO");
  assert.equal(cepInstitutionByClabePrefix("638"), "NUBANK");
  assert.equal(cepInstitutionByClabePrefix("646"), "STP");
  assert.equal(cepInstitutionByClabePrefix("999"), null);
  // El banco de su CLABE manda sobre lo que diga la captura.
  const guide = cepGuide({
    date: "2026-12-11",
    trackingKey: "MBAN01002512110012345678",
    amountCents: 35_050,
    fromBank: "Mercado Pago",
    toBank: "Nu",
    ownBankCode: "072",
    ownLast4: "4321",
  });
  assert.match(guide, /• Fecha de operación: 11-12-2026/);
  assert.match(guide, /• Clave de rastreo: MBAN01002512110012345678/);
  assert.match(guide, /• Institución emisora: Mercado Pago W/);
  assert.match(guide, /• Institución receptora: BANORTE/);
  assert.match(guide, /• Cuenta beneficiaria: tu CLABE \(la que termina en 4321\)/);
  assert.match(guide, /• Monto: 350\.50/);
  // Lo que no se sabe se dice, no se inventa.
  const blind = cepGuide({ date: null, trackingKey: null, amountCents: 10_000, fromBank: "Banco Raro", toBank: null, ownBankCode: null, ownLast4: null });
  assert.match(blind, /• Institución emisora: la de Banco Raro/);
  assert.match(blind, /• Institución receptora: tu banco/);
  assert.match(blind, /• Cuenta beneficiaria: tu CLABE, o el número de tarjeta o celular donde te pagaron/);
});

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
    confirmWindowMs: 15 * MIN,
    ...over,
  };
}

function flow(store: Store, byAccount: Record<string, PeyTransaction[]>, read: ReceiptReading | null): FlowDeps & { seen: number } {
  withOwnAccount(store, [OWNER]);
  const pey: PeyPort = {
    async push() {
      throw new Error("no se cobra nada");
    },
    async qr() {
      throw new Error("no se cobra nada");
    },
    async link() {
      throw new Error("no se cobra nada");
    },
    async transactionsByBankAccount(id): Promise<PeyTransactionPage> {
      return { items: byAccount[id] ?? [], nextToken: null };
    },
  };
  const deps: FlowDeps & { seen: number } = {
    store,
    config: config(),
    pey,
    complete: async () => ({ content: "Va.", toolCalls: [] }),
    transcribe: async () => "",
    now: () => NOW,
    seen: 0,
    readReceipt: async (bytes, mime) => {
      deps.seen += 1;
      assert.equal(mime, "image/jpeg");
      assert.equal(bytes.toString(), "captura");
      return read;
    },
  };
  return deps;
}

let seq = 0;
async function sendImage(deps: FlowDeps, caption = ""): Promise<Outbound[]> {
  const messageId = `img${++seq}`;
  const handled = await handleInbound(deps, { type: "image", owner: OWNER, messageId, mime: "image/jpeg", caption, data: Buffer.from("captura") });
  if (handled.claimed) ackInbound(deps.store, messageId);
  return handled.messages;
}

function textOf(messages: Outbound[]): string {
  const first = messages[0];
  return first && first.kind === "text" ? first.text : "";
}

test("en WhatsApp: reenvía la captura y Zaldo la cruza contra los pagos de SU cuenta en pey", async () => {
  _resetReceiptLimits();
  const store = memoryStore();
  const deps = flow(store, { "01CUENTA1111": [tx("T1", 35_000, { trackingKey: "MBAN01002612110000123" })] }, reading());
  starts(textOf(await sendImage(deps)), "*Sí cayó.* Ese pago de *$350.00* ya está en tu cuenta");
  assert.equal(deps.seen, 1);
  // Queda en la conversación, para que "¿y ese de quién era?" tenga a qué referirse.
  assert.deepEqual(
    store.recentTurns(OWNER).map((turn) => turn.role),
    ["user", "assistant"],
  );
  assert.equal(store.recentTurns(OWNER)[0]?.content, "[Mandó una imagen]");
});

test("una foto que no es comprobante con texto se atiende como texto; sin texto, se pide la captura", async () => {
  _resetReceiptLimits();
  const notReceipt = { ...reading(), isReceipt: false };
  const deps = flow(memoryStore(), {}, notReceipt);
  assert.equal(textOf(await sendImage(deps, "¿cómo voy hoy?")), "Va.");
  starts(textOf(await sendImage(deps)), "Eso no parece un comprobante de transferencia.");
});

test("cada lectura cuesta: hay un tope de comprobantes por hora", async () => {
  _resetReceiptLimits();
  const deps = flow(memoryStore(), {}, reading({ trackingKey: null }));
  for (let i = 0; i < 20; i++) await sendImage(deps);
  starts(textOf(await sendImage(deps)), "Ya revisé muchos comprobantes en esta hora.");
  assert.equal(deps.seen, 20);
});

test("en WhatsApp: lo que no pasó por Zaldo se busca en el CEP de Banxico, con la CLABE que da pey en el momento", async () => {
  _resetReceiptLimits();
  const store = memoryStore();
  const deps = flow(store, {}, reading({ fromBank: "BBVA México", toBank: "Banorte" }));
  const asked: CepQuery[] = [];
  deps.pey.bankAccountClabe = async (id) => (id === "01CUENTA1111" ? "072180000000041111" : null);
  deps.cep = async (query) => {
    asked.push(query);
    return {
      kind: "found",
      payment: {
        date: "2026-12-11",
        time: "13:31",
        trackingKey: query.trackingKey,
        amountCents: query.amountCents,
        payerName: "MARIA LOPEZ",
        payerBank: "BBVA MEXICO",
        payerAccountLast4: "0005",
        receiverBank: "BANORTE",
        receiverAccountLast4: "1111",
      },
    };
  };
  const text = textOf(await sendImage(deps));
  starts(text, "*Sí cayó, lo confirma Banxico.* Maria Lopez te pagó *$350.00* desde BBVA MEXICO");
  assert.deepEqual(asked, [
    {
      date: "2026-12-11",
      trackingKey: "MBAN01002612110000123",
      emisor: "40012",
      receptor: "40072",
      account: "072180000000041111",
      amountCents: 35_000,
    },
  ]);
  // La CLABE completa no queda en la conversación ni en el perfil.
  assert.ok(!JSON.stringify(store.recentTurns(OWNER)).includes("072180000000041111"));
  assert.ok(!JSON.stringify(store.getProfile(OWNER)).includes("072180000000041111"));

  // Banxico no lo tiene: se dice que no existe.
  deps.cep = async () => ({ kind: "not_found" });
  starts(textOf(await sendImage(deps)), "*Banxico no tiene ese pago.*");

  // Banxico no contesta: queda la guía para consultarlo a mano.
  deps.cep = async () => ({ kind: "error", message: "caído" });
  assert.match(textOf(await sendImage(deps)), /• Institución emisora: BBVA MEXICO/);
});

test("sin todo lo que Banxico pide, no se consulta: queda la guía para hacerlo a mano", async () => {
  _resetReceiptLimits();
  let calls = 0;
  const cases: [string, Partial<ReceiptReading>, string | null][] = [
    ["sin clave de rastreo", { trackingKey: null }, "072180000000041111"],
    ["sin fecha", { date: null }, "072180000000041111"],
    ["banco que envía desconocido", { fromBank: "Banco Raro" }, "072180000000041111"],
    ["la captura dice otra cuenta (una tarjeta)", { toAccountLast4: "9876" }, "072180000000041111"],
    ["pey no da la CLABE completa", {}, null],
    ["pey da una CLABE que no es la registrada", {}, "072180000000049999"],
    ["pey da una CLABE inválida", {}, "072180000000041110"],
  ];
  for (const [why, over, clabe] of cases) {
    const store = memoryStore();
    const deps = flow(store, {}, reading(over));
    deps.pey.bankAccountClabe = async () => clabe;
    deps.cep = async () => {
      calls += 1;
      return { kind: "not_found" };
    };
    starts(textOf(await sendImage(deps)), "*No lo puedo confirmar desde aquí:*");
    assert.equal(calls, 0, why);
  }
  // Sin cuenta propia activa tampoco: no hay CLABE que buscar.
  const store = memoryStore();
  const deps = flow(store, {}, reading());
  store.setProfile({ ...store.getProfile(OWNER), bank: undefined });
  deps.pey.bankAccountClabe = async () => "072180000000041111";
  deps.cep = async () => {
    calls += 1;
    return { kind: "not_found" };
  };
  await sendImage(deps);
  assert.equal(calls, 0);
});

test("captura de un pago a otra cuenta, sin clave: Banxico primero; si falta algo se dice qué leyó y se pide justo eso", async () => {
  _resetReceiptLimits();
  const store = memoryStore();
  // Como la captura de Mercado Pago: a una tarjeta BBVA terminada en 5958, sin clave de rastreo a la vista.
  const mp = reading({ amountCents: 200_000, date: "2026-12-05", time: "12:38", trackingKey: null, fromBank: "Mercado Pago Wallet", toBank: "BBVA MEXICO", toAccountLast4: "5958" });
  const deps = flow(store, {}, mp);
  deps.pey.bankAccountClabe = async () => "072180000000041111";
  const asked: CepQuery[] = [];
  deps.cep = async (query) => {
    asked.push(query);
    return {
      kind: "found",
      payment: {
        date: query.date,
        time: "12:38",
        trackingKey: query.trackingKey,
        amountCents: query.amountCents,
        payerName: "JUAN PEREZ",
        payerBank: "Mercado Pago W",
        payerAccountLast4: "5894",
        receiverBank: "BBVA MEXICO",
        receiverAccountLast4: "5958",
      },
    };
  };

  const first = textOf(await sendImage(deps));
  starts(first, "*No lo puedo confirmar desde aquí:*");
  // No es a su cuenta de pey: eso sí se le dice.
  assert.match(first, /Señales raras: la cuenta que recibe termina en 5958 y la tuya en 1111\./);
  assert.match(first, /Para confirmarlo con Banxico me faltan:\n• la \*clave de rastreo\*: .*Mercado Pago Wallet.*\n• la cuenta completa que recibió, la que termina en 5958/);
  assert.equal(asked.length, 0);

  // Contesta con la clave y la tarjeta: se busca al momento, con la tarjeta y los bancos de la captura.
  const answer = await handleInbound(deps, { type: "text", owner: OWNER, messageId: "t-cep-1", text: "la clave es MPAGO2612050012345 y la tarjeta 4152 3138 0800 5958" });
  const reply = textOf(answer.messages);
  starts(reply, "*Sí cayó, lo confirma Banxico.* Juan Perez pagó *$2,000.00*");
  assert.match(reply, /a la cuenta terminada en 5958/);
  assert.match(reply, /Guardé la cuenta terminada en 5958 para la próxima/);
  assert.deepEqual(asked, [
    { date: "2026-12-05", trackingKey: "MPAGO2612050012345", emisor: "90722", receptor: "40012", account: "4152313808005958", amountCents: 200_000 },
  ]);
  // La tarjeta completa no queda en la conversación.
  assert.ok(!JSON.stringify(store.recentTurns(OWNER)).includes("4152313808005958"));
  assert.equal(store.getProfile(OWNER).payAccounts?.[0]?.last4, "5958");

  // La siguiente captura a esa tarjeta, ya con clave: Banxico al momento, sin preguntar nada.
  _resetReceiptLimits();
  const again = flow(store, {}, { ...mp, trackingKey: "MPAGO2612050099999" });
  again.cep = deps.cep;
  starts(textOf(await sendImage(again)), "*Sí cayó, lo confirma Banxico.*");
  assert.equal(asked.at(-1)?.account, "4152313808005958");

  // Se puede olvidar.
  const forget = await handleInbound(deps, { type: "text", owner: OWNER, messageId: "t-cep-2", text: "olvida la cuenta 5958" });
  assert.equal(textOf(forget.messages), "Listo, olvidé la cuenta terminada en 5958.");
  assert.deepEqual(store.getProfile(OWNER).payAccounts, []);
});

test("si solo falta la clave, se pide solo la clave; dentro del mismo banco se dice que Banxico no la registra", async () => {
  _resetReceiptLimits();
  const store = memoryStore();
  let calls = 0;
  const deps = flow(store, {}, reading({ trackingKey: null, fromBank: "BBVA México", toBank: "Banorte" }));
  deps.pey.bankAccountClabe = async () => "072180000000041111";
  deps.cep = async () => {
    calls += 1;
    return { kind: "not_found" };
  };
  const text = textOf(await sendImage(deps));
  assert.match(text, /Para confirmarlo con Banxico me falta:\n• la \*clave de rastreo\*/);
  assert.doesNotMatch(text, /cuenta completa/);
  // Sin señales raras tampoco se da por bueno.
  assert.match(text, /No veo señales de edición, pero una captura bien hecha también se ve así: eso no prueba que el dinero llegó\./);
  assert.equal(calls, 0);
  // Un texto sin clave ni cuenta sigue su camino normal.
  assert.equal(textOf((await handleInbound(deps, { type: "text", owner: OWNER, messageId: "t-cep-3", text: "¿cómo voy hoy?" })).messages), "Va.");
  // Con la clave, se busca en su CLABE de pey.
  starts(textOf((await handleInbound(deps, { type: "text", owner: OWNER, messageId: "t-cep-4", text: "MBAN01002612110000777" })).messages), "*Banxico no tiene ese pago.*");
  assert.equal(calls, 1);

  _resetReceiptLimits();
  const same = flow(memoryStore(), {}, reading({ fromBank: "BBVA", toBank: "BBVA México", toAccountLast4: "9876" }));
  same.cep = async () => {
    calls += 1;
    return { kind: "not_found" };
  };
  assert.match(textOf(await sendImage(same)), /Es una transferencia dentro de BBVA: no pasa por el SPEI, así que Banxico no la registra/);
  assert.equal(calls, 1);
});
