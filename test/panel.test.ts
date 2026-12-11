import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { panelAssetsSource } from "../scripts/build-panel.js";
import type { Completer } from "../src/agent.js";
import type { AppConfig } from "../src/config.js";
import { ackInbound, BOCINA_ASK, handleInbound, PANEL_ASK, type FlowDeps, type PeyPort } from "../src/flows.js";
import {
  _resetPanelLimits,
  cajaOf,
  cleanPrefs,
  dailySales,
  handlePanel,
  panelLink,
  PANEL_LINK_TTL_MS,
  PANEL_SESSION_MS,
  WIDGETS,
  type PanelDeps,
  type PanelReply,
} from "../src/panel/index.js";
import { applyBridgePhoto, imageType, MAX_PHOTO_BYTES, memoryPhotos, photoOwners } from "../src/panel/fotos.js";
import { memoryStore, type Charge, type Store } from "../src/store.js";

const OWNER = "5215511111111";
const OTHER = "5215522222222";
const NOW = Date.parse("2026-12-10T18:00:00.000Z");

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

const pey: PeyPort = {
  async push() {
    return { transactionId: "txn_1", codiId: "codi" };
  },
  async qr() {
    return { id: "idc_1", qrString: "{}" };
  },
  async link() {
    return { id: "link_1", url: "https://app.mipey.mx/payment-link/x" };
  },
};

const never: Completer = async () => {
  throw new Error("el modelo no debió participar");
};

let clock = NOW;

function setup(complete: Completer = never): { store: Store; deps: PanelDeps } {
  clock = NOW;
  _resetPanelLimits();
  const store = memoryStore();
  store.setProfile({ owner: OWNER, name: "Ana", phone: "5511111111", onboarded: true });
  return {
    store,
    deps: {
      flows: { store, config: config(), pey, complete, transcribe: async () => "", now: () => clock },
      botNumber: () => "5215599999999",
      build: "prueba",
    },
  };
}

function request(method: string, path: string, body?: unknown, session?: string, ip = "1.1.1.1") {
  const raw = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  return {
    method,
    path,
    query: {},
    headers: { "x-forwarded-for": ip, ...(session ? { authorization: `Bearer ${session}` } : {}) },
    body: async () => raw,
  };
}

function parse(reply: PanelReply | null): Record<string, any> {
  assert.ok(reply, "el panel debió contestar");
  return JSON.parse(String(reply.body)) as Record<string, any>;
}

function tokenOf(link: string | null): string {
  assert.ok(link);
  const token = link.split("#t=")[1];
  assert.ok(token);
  return token;
}

async function enter(deps: PanelDeps, owner = OWNER): Promise<string> {
  const token = tokenOf(panelLink(deps.flows.config, owner, clock));
  const opened = parse(await handlePanel(deps, request("POST", "/panel/api/entrar", { t: token })));
  assert.equal(opened.ok, true);
  return opened.session as string;
}

function charge(over: Partial<Charge>): Charge {
  return {
    id: crypto.randomUUID(),
    owner: OWNER,
    payerName: "Luis",
    payerPhone: "5533333333",
    amountCents: 10_000,
    concept: "corte",
    method: "push",
    status: "paid",
    numRef: null,
    peyTransactionId: null,
    peyExternalId: null,
    linkUrl: null,
    createdAt: NOW - 60_000,
    confirmBy: NOW,
    expiresAt: null,
    paidAt: NOW - 30_000,
    expiryNotified: false,
    paidNoticeSent: true,
    ...over,
  };
}

test("assets.ts está al día con src/panel/client (npm run panel:build)", () => {
  const current = readFileSync(new URL("../src/panel/assets.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.equal(current, panelAssetsSource(), "corre npm run panel:build");
});

test("«mi panel» y sus variantes piden el panel; una frase con otra cosa no", () => {
  for (const text of ["mi panel", "Panel", "quiero mi panel", "dame el link de mi panel", "entrar al panel", "abre mi consola", "dashboard", "mándame el acceso a mi panel", "¿mi panel?"]) {
    assert.ok(PANEL_ASK.test(text), text);
  }
  for (const text of ["cóbrale 200 a Ana por el panel solar", "mi página de mostrador", "corte de hoy", "panel solar de 300"]) {
    assert.ok(!PANEL_ASK.test(text), text);
  }
});

test("«mi panel» en WhatsApp manda un link de un solo uso, sin pasar por el modelo ni guardarlo en la conversación", async () => {
  const { store, deps } = setup();
  const handled = await handleInbound(deps.flows, { type: "text", owner: OWNER, messageId: "m1", text: "mi panel" });
  ackInbound(store, "m1");
  const first = handled.messages[0];
  assert.equal(first?.kind, "text");
  const text = first?.kind === "text" ? first.text : "";
  assert.match(text, /https:\/\/zaldo\.example\/panel#t=[\w-]+\.[\w-]+/);
  assert.ok(!store.recentTurns(OWNER).some((turn) => turn.content.includes("#t=")), "el link no queda en la conversación");
});

test("el link abre una sesión una sola vez; vencido o alterado no sirve", async () => {
  const { deps } = setup();
  const token = tokenOf(panelLink(deps.flows.config, OWNER, clock));
  const first = parse(await handlePanel(deps, request("POST", "/panel/api/entrar", { t: token })));
  assert.equal(first.ok, true);
  assert.equal(first.exp, NOW + PANEL_SESSION_MS);
  const again = await handlePanel(deps, request("POST", "/panel/api/entrar", { t: token }));
  assert.equal(again?.status, 410);

  const late = tokenOf(panelLink(deps.flows.config, OWNER, clock));
  clock = NOW + PANEL_LINK_TTL_MS + 1;
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/entrar", { t: late })))?.status, 410);
  clock = NOW;

  // Otro dueño en el mismo token: la firma ya no cuadra.
  const [payload, mac] = tokenOf(panelLink(deps.flows.config, OWNER, clock)).split(".");
  const data = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  const forged = `${Buffer.from(JSON.stringify({ ...data, o: OTHER })).toString("base64url")}.${mac}`;
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/entrar", { t: forged })))?.status, 410);
  // Un token de sesión no sirve como link, ni al revés.
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/entrar", { t: first.session })))?.status, 410);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, token)))?.status, 401);
});

test("entrar tiene límite por IP", async () => {
  const { deps } = setup();
  let last: PanelReply | null = null;
  for (let i = 0; i < 21; i++) last = await handlePanel(deps, request("POST", "/panel/api/entrar", { t: "x.y" }, undefined, "9.9.9.9"));
  assert.equal(last?.status, 429);
});

test("sin sesión la API no contesta nada; la sesión vence a los 30 días", async () => {
  const { deps } = setup();
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen")))?.status, 401);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, "basura.basura")))?.status, 401);
  const session = await enter(deps);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)))?.status, 200);
  clock = NOW + PANEL_SESSION_MS + 1;
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)))?.status, 401);
});

test("cerrar sesión en todos lados, o borrar sus datos, invalida las sesiones abiertas", async () => {
  const { store, deps } = setup();
  const one = await enter(deps);
  const two = await enter(deps);
  assert.equal(parse(await handlePanel(deps, request("POST", "/panel/api/salir-todo", {}, one))).ok, true);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, two)))?.status, 401);

  const three = await enter(deps);
  store.resetOwner(OWNER);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, three)))?.status, 401);
});

test("el resumen trae solo lo de esa persona, con la caja en números", async () => {
  const { store, deps } = setup();
  store.insertCharge(charge({ amountCents: 15_000, items: [{ name: "corte", qty: 1, unitCents: 15_000 }] }));
  store.insertCharge(charge({ amountCents: 5_000, payerName: "Eva", payerPhone: "5544444444", tipCents: 500 }));
  store.insertCharge(charge({ status: "pending", paidAt: null, amountCents: 7_000 }));
  store.insertCharge(charge({ owner: OTHER, amountCents: 99_900 }));
  store.insertNote({ id: "n1", owner: OWNER, kind: "ingreso", amountCents: 2_000, concept: "tacos", who: null, createdAt: NOW - 1000 });
  store.insertNote({ id: "n2", owner: OWNER, kind: "gasto", amountCents: 3_000, concept: "harina", who: null, createdAt: NOW - 1000, category: "insumos" });
  store.insertNote({ id: "n3", owner: OWNER, kind: "deuda", amountCents: 4_000, concept: "cortes", who: "Juan", createdAt: NOW - 1000 });
  const session = await enter(deps);
  const data = parse(await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)));
  assert.equal(data.ok, true);
  assert.equal(data.me.name, "Ana");
  assert.equal(data.charges.length, 3, "no se cuela el cobro de otra persona");
  assert.equal(data.caja.hoy.codiCents, 20_000);
  assert.equal(data.caja.hoy.cashCents, 2_000);
  assert.equal(data.caja.hoy.soldCents, 22_000);
  assert.equal(data.caja.hoy.spentCents, 3_000);
  assert.equal(data.caja.hoy.leftCents, 19_000);
  assert.equal(data.caja.hoy.tipsCents, 500);
  assert.deepEqual(data.caja.hoy.expenses, [{ category: "insumos", cents: 3_000 }]);
  assert.deepEqual(data.pending, { count: 1, cents: 7_000 });
  assert.deepEqual(data.debts.fiado, [{ who: "Juan", cents: 4_000, count: 1 }]);
  assert.equal(data.clients[0].name, "Luis");
  assert.equal(data.series.length, 14);
  assert.equal(data.series[13].cents, 22_000);
  assert.equal(data.plan.name, "Gratis");
  assert.equal(data.prefs.theme, "auto");
  assert.deepEqual(data.prefs.widgets.map((w: { id: string }) => w.id), [...WIDGETS]);
  assert.equal(data.counterLink, null, "sin cuenta activa no hay página de mostrador");
});

test("las ventas por día caen en el día de México", () => {
  const { store, deps } = setup();
  // 23:30 del 9 de diciembre en México (05:30 UTC del 10).
  store.insertCharge(charge({ paidAt: Date.parse("2026-12-10T05:30:00.000Z"), amountCents: 1_000 }));
  const series = dailySales(deps.flows, OWNER, NOW, 3);
  assert.deepEqual(series.map((day) => day.cents), [0, 1_000, 0]);
  assert.equal(cajaOf(deps.flows, OWNER, "ayer", NOW).codiCents, 1_000);
});

test("ajustes: se guarda lo válido y se ignora lo demás", async () => {
  const { store, deps } = setup();
  const session = await enter(deps);
  const saved = parse(
    await handlePanel(
      deps,
      request(
        "POST",
        "/panel/api/ajustes",
        {
          name: "  Ana  <b>López</b> ",
          business: "Estética Ana",
          goal: "2,500",
          prefs: { theme: "oscuro", accent: "verde-neon", widgets: [{ id: "ventas", on: false }, { id: "ventas", on: true }, { id: "hackeo", on: true }, { id: "hoy" }] },
        },
        session,
      ),
    ),
  );
  assert.equal(saved.ok, true);
  const profile = store.getProfile(OWNER);
  assert.equal(profile.name, "Ana bLópez/b");
  assert.equal(profile.business, "Estética Ana");
  assert.equal(profile.dailyGoalCents, 250_000);
  assert.equal(profile.panel?.theme, "oscuro");
  assert.equal(profile.panel?.accent, undefined, "un color que no existe no se guarda");
  const ids = profile.panel?.widgets?.map((w) => w.id) ?? [];
  assert.deepEqual(ids.slice(0, 2), ["ventas", "hoy"]);
  assert.equal(profile.panel?.widgets?.[0]?.on, false);
  assert.equal(new Set(ids).size, WIDGETS.length, "sin repetidos y con todas las tarjetas");
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/ajustes", { goal: "mucho" }, session)))?.status, 422);
  // La sesión sigue valiendo después de guardar.
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)))?.status, 200);
});

test("cleanPrefs agrega al final las tarjetas nuevas", () => {
  const prefs = cleanPrefs({ widgets: [{ id: "plan", on: true }] });
  assert.equal(prefs.widgets?.[0]?.id, "plan");
  assert.equal(prefs.widgets?.length, WIDGETS.length);
});

test("catálogo: agregar, renombrar y borrar", async () => {
  const { store, deps } = setup();
  const session = await enter(deps);
  assert.equal(parse(await handlePanel(deps, request("POST", "/panel/api/producto", { name: "Corte", price: "150" }, session))).ok, true);
  assert.equal(parse(await handlePanel(deps, request("POST", "/panel/api/producto", { name: "Corte de cabello", price: "180.50", previous: "Corte" }, session))).ok, true);
  assert.deepEqual(store.listProducts(OWNER).map((p) => [p.name, p.priceCents]), [["Corte de cabello", 18_050]]);
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/producto", { name: "Gel", price: "0" }, session)))?.status, 422);
  assert.equal(parse(await handlePanel(deps, request("POST", "/panel/api/producto", { name: "Corte de cabello", remove: true }, session))).ok, true);
  assert.equal(store.listProducts(OWNER).length, 0);
});

test("el chat del panel es el mismo agente y la misma conversación que WhatsApp", async () => {
  const { store, deps } = setup(async () => ({ content: "Hoy llevas $0.00, Ana.", toolCalls: [] }));
  const session = await enter(deps);
  const said = parse(await handlePanel(deps, request("POST", "/panel/api/chat", { text: "¿cómo voy hoy?" }, session)));
  assert.equal(said.ok, true);
  assert.equal(said.messages[0].kind, "text");
  assert.match(said.messages[0].text, /Hoy llevas \*?\$0\.00\*?, Ana\./);
  const turns = store.recentTurns(OWNER);
  assert.deepEqual(turns.map((turn) => turn.role), ["user", "assistant"]);
  const history = parse(await handlePanel(deps, request("GET", "/panel/api/chat", undefined, session)));
  assert.equal(history.messages.length, 2);
  assert.equal(history.messages[0].text, "¿cómo voy hoy?");
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/chat", {}, session)))?.status, 400);
});

test("el chat no deja confirmar un cobro de otra persona", async () => {
  const { store, deps } = setup();
  const theirs = charge({ owner: OTHER, status: "awaiting_confirm", paidAt: null });
  store.insertCharge(theirs);
  const session = await enter(deps);
  const reply = await handlePanel(deps, request("POST", "/panel/api/chat", { button: `c:${theirs.id}` }, session));
  assert.equal(reply?.status, 404);
  assert.equal(store.getCharge(theirs.id)?.status, "awaiting_confirm");
});

test("la página del panel sale con su CSP, y su JS y CSS del mismo núcleo", async () => {
  const { deps } = setup();
  const page = await handlePanel(deps, request("GET", "/panel"));
  assert.equal(page?.status, 200);
  assert.match(page?.type ?? "", /text\/html/);
  assert.ok(page?.body.includes("script-src 'self'"));
  assert.ok(page?.body.includes('data-bot="5215599999999"'));
  assert.ok(!/<script>/.test(String(page?.body ?? "")), "sin scripts en línea");
  const js = await handlePanel(deps, request("GET", "/panel/app.js"));
  assert.match(js?.type ?? "", /javascript/);
  assert.ok(!(js?.body ?? "").includes("innerHTML"), "el panel arma todo con textContent");
  const css = await handlePanel(deps, request("GET", "/panel/app.css"));
  assert.match(css?.type ?? "", /text\/css/);
  assert.equal(await handlePanel(deps, request("GET", "/panelito")), null);
});

/* ── Foto de perfil ─────────────────────────────────────────────────── */

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 2)]);

test("la foto de WhatsApp llega por el puente; la que sube la persona gana; quitarla la borra", async () => {
  const { store, deps } = setup();
  const photos = memoryPhotos();
  deps.photos = photos;
  const session = await enter(deps);

  applyBridgePhoto(store, photos, OWNER, JPEG.toString("base64"), NOW);
  let data = parse(await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)));
  assert.equal(data.photo.source, "whatsapp");
  const image = await handlePanel(deps, request("GET", "/panel/api/foto", undefined, session));
  assert.equal(image?.type, "image/jpeg");
  assert.ok(Buffer.isBuffer(image?.body) && image.body.equals(JPEG));
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/foto")))?.status, 401, "la foto también pide sesión");

  const uploaded = parse(await handlePanel(deps, request("POST", "/panel/api/foto", { image: `data:image/png;base64,${PNG.toString("base64")}` }, session)));
  assert.equal(uploaded.photo.source, "propia");
  // El puente ya no la pisa, ni aunque diga que en WhatsApp no hay foto.
  applyBridgePhoto(store, photos, OWNER, JPEG.toString("base64"), NOW);
  applyBridgePhoto(store, photos, OWNER, null, NOW);
  assert.equal(photos.read(OWNER)?.type, "image/png");

  assert.equal(parse(await handlePanel(deps, request("POST", "/panel/api/foto", { remove: true }, session))).ok, true);
  assert.equal(photos.read(OWNER), null);
  data = parse(await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, session)));
  assert.equal(data.photo, null);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/foto", undefined, session)))?.status, 404);
});

test("una foto que no es imagen, o que pesa demasiado, no se guarda", async () => {
  const { deps } = setup();
  deps.photos = memoryPhotos();
  const session = await enter(deps);
  const svg = Buffer.from("<svg onload=alert(1)>").toString("base64");
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/foto", { image: `data:image/png;base64,${svg}` }, session)))?.status, 422);
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/foto", { image: "data:image/svg+xml;base64,AAAA" }, session)))?.status, 422);
  const big = Buffer.concat([JPEG, Buffer.alloc(MAX_PHOTO_BYTES)]).toString("base64");
  assert.equal((await handlePanel(deps, request("POST", "/panel/api/foto", { image: `data:image/jpeg;base64,${big}` }, session)))?.status, 422);
  assert.equal(imageType(Buffer.from("hola")), null);
});

test("si en WhatsApp ya no hay foto, se quita; «borra mis datos» también borra el archivo", () => {
  const { store } = setup();
  const photos = memoryPhotos();
  applyBridgePhoto(store, photos, OWNER, JPEG.toString("base64"), NOW);
  applyBridgePhoto(store, photos, OWNER, null, NOW);
  assert.equal(store.getProfile(OWNER).photo, undefined);
  assert.equal(photos.read(OWNER), null);

  applyBridgePhoto(store, photos, OWNER, JPEG.toString("base64"), NOW);
  store.resetOwner(OWNER);
  photos.sweep(photoOwners(store));
  assert.equal(photos.read(OWNER), null);
});

test("la bocina: el link sale del panel o de WhatsApp, ve solo montos y horas, y suena solo con lo nuevo", async () => {
  const { store, deps } = setup();
  store.insertCharge(charge({ id: "viejo", amountCents: 20_000, paidAt: NOW - 3_600_000, concept: "tinte" }));
  const session = await enter(deps);
  const minted = parse(await handlePanel(deps, request("POST", "/panel/api/bocina", {}, session)));
  assert.equal(minted.ok, true);
  const key = String(minted.url).split("#k=")[1];
  assert.ok(String(minted.url).startsWith("https://zaldo.example/bocina#k="));
  assert.ok(key);

  const page = await handlePanel(deps, request("GET", "/bocina"));
  assert.match(String(page?.body), /script-src 'self'/);
  assert.match(String(page?.body), /Toca para activar la bocina/);
  assert.match(String((await handlePanel(deps, request("GET", "/bocina/app.js")))?.body), /Recibiste/);

  const feed = (since = 0) => {
    const req = request("GET", "/bocina/api/pagos", undefined, key);
    return handlePanel(deps, { ...req, query: since ? { desde: String(since) } : {} }).then(parse);
  };
  // Al abrir: cómo va el día, sin hacer sonar lo de antes.
  const first = await feed();
  assert.deepEqual(first.pagos, []);
  assert.deepEqual(first.today, { cents: 20_000, count: 1 });
  assert.deepEqual(first.recent, [{ id: "viejo", cents: 20_000, at: NOW - 3_600_000 }]);
  // Un pago nuevo: sale una sola vez, con propina incluida, y sin cliente ni concepto.
  store.insertCharge(charge({ id: "nuevo", amountCents: 35_000, tipCents: 5_000, paidAt: NOW + 1_000 }));
  const next = await feed(NOW);
  assert.deepEqual(next.pagos, [{ id: "nuevo", cents: 40_000, at: NOW + 1_000 }]);
  assert.equal(JSON.stringify(next).includes("Luis") || JSON.stringify(next).includes("corte"), false);
  assert.deepEqual((await feed(NOW + 1_000)).pagos, []);

  // Una sesión del panel no abre la bocina, ni la bocina el panel.
  assert.equal((await handlePanel(deps, request("GET", "/bocina/api/pagos", undefined, session)))?.status, 401);
  assert.equal((await handlePanel(deps, request("GET", "/panel/api/resumen", undefined, key)))?.status, 401);
  // «Cerrar en todos lados» también apaga la bocina.
  await handlePanel(deps, request("POST", "/panel/api/salir-todo", {}, session));
  assert.equal((await handlePanel(deps, request("GET", "/bocina/api/pagos", undefined, key)))?.status, 401);
});

test("«mi bocina» en WhatsApp manda su link sin pasar por el modelo ni guardarlo en la conversación", async () => {
  const { store, deps } = setup();
  for (const text of ["mi bocina", "Bocina", "activa la bocina", "dame el link de la bocina", "la chicharra", "¿mi bocina?"]) {
    assert.equal(BOCINA_ASK.test(text), true, text);
  }
  for (const text of ["la bocina de mi coche no suena", "cóbrale 300 a Ana por la bocina"]) {
    assert.equal(BOCINA_ASK.test(text), false, text);
  }
  const handled = await handleInbound(deps.flows, { type: "text", owner: OWNER, messageId: "boc-1", text: "mi bocina" });
  ackInbound(store, "boc-1");
  const text = handled.messages[0]?.kind === "text" ? handled.messages[0].text : "";
  assert.match(text, /^Tu Bocina Zaldo:\nhttps:\/\/zaldo\.example\/bocina#k=/);
  assert.match(text, /si no sonó, no cayó/);
  assert.equal(store.recentTurns(OWNER).at(-1)?.content, "Te mandé el link de tu bocina.");
});
