/**
 * La consulta al CEP de Banxico: lo que contesta valida.do en cada caso, la
 * sesión que se lleva a descarga.do y lo que se le dice al negocio.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { banxicoCep, parseCepXml, type CepQuery } from "../src/cep.js";
import { cepVerdict, type ReceiptReading, type Verdict } from "../src/comprobante.js";

const NOW = Date.parse("2026-12-11T20:00:00.000Z"); // 14:00 en CDMX

/** Con la forma del XML que regresa descarga.do (datos inventados). */
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<SPEI_Tercero FechaOperacion="2026-12-11" Hora="13:42:10" ClaveSPEI="40072" sello="c2VsbG8=" numeroCertificado="00000100000100014853" cadenaCDA="||1|11122026|11122026|134210|40072|BBVA MEXICO|JUAN P&#201;REZ L&Oacute;PEZ|40|012180000000000005|XAXX010101000|BANORTE|NEGOCIO|40|072180000000041111|XAXX010101000|Pago|0.00|350.00|NA" claveRastreo="MBAN01002612110000123">
    <Beneficiario BancoReceptor="BANORTE" Nombre="NEGOCIO" TipoCuenta="40" Cuenta="072180000000041111" RFC="XAXX010101000" Concepto="Pago" IVA="0.00" MontoPago="350.00"/>
    <Ordenante BancoEmisor="BBVA MEXICO" Nombre="JUAN P&#201;REZ L&#211;PEZ" TipoCuenta="40" Cuenta="012180000000000005" RFC="XAXX010101000"/>
</SPEI_Tercero>`;

/** Lo que trae toda respuesta de valida.do, encuentre o no: el JavaScript menciona las devueltas. */
const SCRIPT = `<script>$(document).ready(function () { if ($(".operacionesLiquidados").length || $(".operacionesDevueltas").length) {} });</script>`;
const FOUND_PAGE = `<div class="cuerpo-msg"><h3>Descargar CEP</h3><p>Gracias por utilizar el servicio de descarga de CEP</p><a href="descarga.do?formato=XML">XML</a></div>${SCRIPT}`;
const NOT_FOUND_PAGE = `<div class="info">Operación no encontrada. El SPEI no ha recibido una orden de pago que cumpla con el criterio de búsqueda especificado.</div>${SCRIPT}`;

const QUERY: CepQuery = {
  date: "2026-12-11",
  trackingKey: "MBAN01002612110000123",
  emisor: "40012",
  receptor: "40072",
  account: "072180000000041111",
  amountCents: 35_000,
};

interface Call {
  url: string;
  method: string;
  body: string;
  cookie: string | null;
}

function fakeBanxico(valida: { status?: number; body: string; cookies?: string[] }, descarga = { status: 200, body: XML }) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? ""), cookie: headers.get("cookie") });
    if (url.endsWith("/valida.do")) {
      const response = new Response(valida.body, { status: valida.status ?? 200, headers: { "Content-Type": "text/html; charset=UTF-8" } });
      for (const cookie of valida.cookies ?? []) response.headers.append("Set-Cookie", cookie);
      return response;
    }
    return new Response(descarga.body, { status: descarga.status, headers: { "Content-Type": "application/xml" } });
  }) as typeof fetch;
  return { calls, lookup: banxicoCep(fetcher, "https://cep.test") };
}

test("del XML del CEP sale quién pagó, desde qué banco, cuánto y a qué hora; de las cuentas solo el final", () => {
  assert.deepEqual(parseCepXml(XML), {
    date: "2026-12-11",
    time: "13:42",
    trackingKey: "MBAN01002612110000123",
    amountCents: 35_000,
    payerName: "JUAN PÉREZ LÓPEZ",
    payerBank: "BBVA MEXICO",
    payerAccountLast4: "0005",
    receiverBank: "BANORTE",
    receiverAccountLast4: "1111",
  });
  assert.equal(parseCepXml("<html>Error</html>"), null);
});

test("si el pago existe, valida.do y descarga.do van con la misma sesión, como en el navegador", async () => {
  const { calls, lookup } = fakeBanxico({ body: FOUND_PAGE, cookies: ["JSESSIONID=abc123; Path=/cep; HttpOnly", "TS01=xyz; Path=/"] });
  const result = await lookup(QUERY);
  assert.equal(result.kind, "found");
  assert.equal(result.kind === "found" ? result.payment.payerName : null, "JUAN PÉREZ LÓPEZ");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.url, "https://cep.test/valida.do");
  assert.equal(calls[0]?.method, "POST");
  const form = new URLSearchParams(calls[0]?.body);
  assert.equal(form.get("fecha"), "11-12-2026");
  assert.equal(form.get("criterio"), "MBAN01002612110000123");
  assert.equal(form.get("emisor"), "40012");
  assert.equal(form.get("receptor"), "40072");
  assert.equal(form.get("cuenta"), "072180000000041111");
  assert.equal(form.get("monto"), "350.00");
  assert.equal(form.get("tipoCriterio"), "T");
  assert.equal(calls[1]?.url, "https://cep.test/descarga.do?formato=XML");
  assert.equal(calls[1]?.cookie, "JSESSIONID=abc123; TS01=xyz");
});

test("cada respuesta de Banxico se entiende: no existe, devuelto, sin CEP todavía, límite y error", async () => {
  // "operacionesDevueltas" en el JavaScript de la página no vuelve devuelto a un pago que no existe.
  const missing = fakeBanxico({ body: NOT_FOUND_PAGE });
  assert.deepEqual(await missing.lookup(QUERY), { kind: "not_found" });
  assert.equal(missing.calls.length, 1, "si no existe, no se descarga nada");

  const returned = fakeBanxico({ body: `<table class="table operacionesDevueltas"><tr><td>Devuelta</td></tr></table>${SCRIPT}` });
  assert.deepEqual(await returned.lookup(QUERY), { kind: "returned" });

  const noCep = fakeBanxico({ body: "<p>Con la informaci&oacute;n proporcionada se identific&oacute; el siguiente pago</p>" });
  assert.deepEqual(await noCep.lookup(QUERY), { kind: "no_cep" });

  const limit = fakeBanxico({ body: "Lo sentimos, pero ha excedido el n&uacute;mero m&aacute;ximo de consultas en este portal" });
  assert.deepEqual(await limit.lookup(QUERY), { kind: "limit" });

  const down = fakeBanxico({ status: 503, body: "Servicio no disponible" });
  assert.equal((await down.lookup(QUERY)).kind, "error");

  const broken = fakeBanxico({ body: FOUND_PAGE }, { status: 200, body: "<html>sesión vencida</html>" });
  assert.equal((await broken.lookup(QUERY)).kind, "error");

  const offline = banxicoCep((async () => {
    throw new Error("ECONNRESET");
  }) as typeof fetch);
  assert.deepEqual(await offline(QUERY), { kind: "error", message: "ECONNRESET" });
});

function reading(over: Partial<ReceiptReading> = {}): ReceiptReading {
  return {
    isReceipt: true,
    amountCents: 35_000,
    date: "2026-12-11",
    time: "13:40",
    trackingKey: "MBAN01002612110000123",
    fromBank: "BBVA",
    toBank: "Banorte",
    toAccountLast4: null,
    doubts: [],
    ...over,
  };
}

const UNCONFIRMED: Verdict = { kind: "sin_confirmar", text: "No lo puedo confirmar." };

test("lo que dijo Banxico, dicho al negocio", () => {
  const payment = parseCepXml(XML);
  assert.ok(payment);
  const found = cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "found", payment }, ownLast4: "1111" }, NOW);
  assert.deepEqual(found, {
    kind: "real",
    text: [
      "*Sí cayó, lo confirma Banxico.* Juan Pérez López te pagó *$350.00* desde BBVA MEXICO (cuenta terminada en 0005) el 11 dic a las 13:42, a tu cuenta terminada en 1111.",
      "Clave de rastreo MBAN01002612110000123.",
    ].join("\n"),
  });
  // Si había un cobro de CoDi abierto por lo mismo, se avisa para no cobrar dos veces.
  const twice = cepVerdict({ kind: "pendiente", text: "" }, reading(), { query: QUERY, result: { kind: "found", payment }, ownLast4: "1111" }, NOW);
  assert.match(twice?.text ?? "", /ese cobro sigue abierto\. Cancélalo/);

  const missing = cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "not_found" }, ownLast4: "1111" }, NOW);
  assert.equal(missing?.kind, "no_existe");
  assert.equal(
    missing?.text,
    [
      "*Banxico no tiene ese pago.* Busqué en el SPEI la clave de rastreo MBAN01002612110000123, por *$350.00*, de BBVA MEXICO a tu cuenta terminada en 1111, del 11-12-2026, y no existe. No entregues.",
      "",
      "Si en la captura la clave o el banco dicen otra cosa, revísalo tú en banxico.org.mx/cep.",
    ].join("\n"),
  );
  // Un pago de hace unos minutos puede no estar todavía: se dice que espere.
  const fresh = cepVerdict(UNCONFIRMED, reading({ time: "13:55" }), { query: QUERY, result: { kind: "not_found" }, ownLast4: "1111" }, NOW);
  assert.match(fresh?.text ?? "", /Si te pagó hace unos minutos, espera un poco/);

  assert.equal(cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "returned" }, ownLast4: "1111" }, NOW)?.kind, "devuelto");
  assert.equal(cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "no_cep" }, ownLast4: "1111" }, NOW)?.kind, "pendiente");
  // Si Banxico no contestó, se queda el veredicto de antes (con la guía para consultarlo a mano).
  assert.equal(cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "limit" }, ownLast4: "1111" }, NOW), null);
  assert.equal(cepVerdict(UNCONFIRMED, reading(), { query: QUERY, result: { kind: "error", message: "x" }, ownLast4: "1111" }, NOW), null);
});
