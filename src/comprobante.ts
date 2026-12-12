/**
 * El verificador de comprobantes.
 *
 * El miedo de quien cobra con transferencias es la captura falsa: alguien
 * enseña un "ya te pagué" editado y se lleva la mercancía. El negocio le
 * reenvía la captura a Zaldo y Zaldo contesta con lo que de verdad sabe:
 *
 * - "Sí cayó" solo si el pago aparece en pey (por su clave de rastreo, o por
 *   monto y hora) o en el libro de Zaldo como pagado.
 * - "Todavía no cae" si el monto es el de un cobro suyo que CoDi aún no marca
 *   como pagado: ahí está el engaño típico.
 * - Si no pasó por Zaldo, lo busca en el CEP de Banxico, la prueba oficial de
 *   toda transferencia SPEI: "lo confirma Banxico" (con quién pagó y desde qué
 *   banco), "Banxico no tiene ese pago", "se devolvió" o "tu banco aún no
 *   confirma el abono".
 * - "No lo puedo confirmar" si ni así se puede: dice qué leyó, las señales
 *   raras y los datos exactos para consultar el CEP a mano. Nunca da por
 *   bueno lo que no puede comprobar.
 *
 * La imagen la lee un modelo con visión; lo que decide el veredicto es este
 * código, cruzando contra pey, el libro y Banxico.
 */
import { CEP_INSTITUTIONS, cepGuide, type CepQuery, type CepResult } from "./cep.js";
import type { AppConfig } from "./config.js";
import { formatMxn } from "./money.js";
import type { PeyTransaction } from "./pey.js";
import type { Charge, Store } from "./store.js";

export interface ReceiptReading {
  /** Si la imagen es un comprobante de transferencia o de pago. */
  isReceipt: boolean;
  amountCents: number | null;
  /** YYYY-MM-DD, como lo dice el comprobante. */
  date: string | null;
  /** HH:MM, 24 horas. */
  time: string | null;
  trackingKey: string | null;
  fromBank: string | null;
  toBank: string | null;
  /** Los últimos 4 dígitos de la cuenta que recibe, si se ven. */
  toAccountLast4: string | null;
  /** Lo raro que vio el modelo en la imagen (letras distintas, cortes, montos encimados). */
  doubts: string[];
}

export type ReceiptReader = (bytes: Buffer, mime: string) => Promise<ReceiptReading | null>;

export const VISION_PROMPT = `Eres el lector de comprobantes de una caja registradora en México. Te mandan la captura de pantalla de un comprobante de transferencia (SPEI, CoDi, DiMo) o de pago de una app bancaria.
Contesta SOLO un objeto JSON con estas llaves:
{"isReceipt": boolean, "amount": number|null, "date": "YYYY-MM-DD"|null, "time": "HH:MM"|null, "trackingKey": string|null, "fromBank": string|null, "toBank": string|null, "toAccountLast4": string|null, "doubts": string[]}
- isReceipt: true solo si es un comprobante de una transferencia o pago ya hecho.
- amount: el monto transferido en pesos (350.5 para $350.50). Sin comisiones.
- trackingKey: la "clave de rastreo" tal cual (letras y números, sin espacios). No la confundas con el "número de referencia" ni con el folio.
- toAccountLast4: los últimos 4 dígitos de la cuenta, tarjeta o celular que RECIBE, si se ven.
- doubts: máximo 3 frases cortas, en español, de señales de edición que de verdad veas (letras de distinto tipo o tamaño, números desalineados, bordes cortados, fecha u hora incongruentes). Lista vacía si no ves nada raro. No inventes.
Si un dato no se ve, null. No agregues nada fuera del JSON.`;

function asText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\u0000-\u001f<>*_~`]/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

/** Lo que contestó el modelo, ya revisado: nada de lo que no venga con la forma esperada. */
export function parseReading(raw: string): ReceiptReading | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const amount = typeof body.amount === "number" ? body.amount : Number(String(body.amount ?? "").replace(/[$,\s]/g, ""));
  const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null;
  const time = typeof body.time === "string" && /^\d{1,2}:\d{2}/.test(body.time) ? body.time.slice(0, 5).padStart(5, "0") : null;
  const key = typeof body.trackingKey === "string" ? body.trackingKey.replace(/[\s-]/g, "").toUpperCase().slice(0, 40) : "";
  const last4 = typeof body.toAccountLast4 === "string" ? body.toAccountLast4.replace(/\D/g, "").slice(-4) : "";
  const doubts = Array.isArray(body.doubts)
    ? body.doubts.map((item) => asText(item, 100)).filter((item): item is string => !!item).slice(0, 3)
    : [];
  return {
    isReceipt: body.isReceipt === true,
    amountCents: Number.isFinite(amount) && amount > 0 && amount <= 10_000_000 ? Math.round(amount * 100) : null,
    date,
    time,
    trackingKey: key || null,
    fromBank: asText(body.fromBank, 40),
    toBank: asText(body.toBank, 40),
    toAccountLast4: last4.length === 4 ? last4 : null,
    doubts,
  };
}

/** Lee la captura con un modelo con visión de OpenRouter. */
export function openRouterReceiptReader(config: AppConfig, fetcher: typeof fetch = fetch): ReceiptReader {
  return async (bytes, mime) => {
    const response = await fetcher("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.openRouterKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/LuisandovalU/Zaldo",
        "X-Title": "Zaldo",
      },
      body: JSON.stringify({
        model: config.visionModel ?? "openai/gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: VISION_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: "Lee este comprobante." },
              { type: "image_url", image_url: { url: `data:${mime};base64,${bytes.toString("base64")}` } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`visión ${response.status}: ${text.slice(0, 160)}`);
    const body = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
    return parseReading(body.choices?.[0]?.message?.content ?? "");
  };
}

/** Las claves de banco de Banxico más comunes (los últimos 3 dígitos de bankCode). */
const BANKS: Record<string, string> = {
  "002": "Banamex",
  "012": "BBVA",
  "014": "Santander",
  "021": "HSBC",
  "030": "BanBajío",
  "036": "Inbursa",
  "044": "Scotiabank",
  "058": "Banregio",
  "062": "Afirme",
  "072": "Banorte",
  "127": "Banco Azteca",
  "130": "Compartamos",
  "137": "BanCoppel",
  "638": "Nu",
  "646": "STP",
  "722": "Mercado Pago",
};

export function bankName(code: string | null | undefined): string | null {
  if (!code) return null;
  const digits = code.replace(/\D/g, "");
  return digits.length >= 3 ? (BANKS[digits.slice(-3)] ?? null) : null;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Ciudad de México: UTC−6, sin horario de verano. */
const MX_OFFSET = 6 * HOUR;

/** El momento que dice el comprobante, en hora de Ciudad de México. */
function stampOf(reading: ReceiptReading): number | null {
  if (!reading.date) return null;
  const at = Date.parse(`${reading.date}T${reading.time ?? "12:00"}:00.000Z`);
  return Number.isFinite(at) ? at + MX_OFFSET : null;
}

function cleanKey(key: string | null | undefined): string {
  return (key ?? "").replace(/[\s-]/g, "").toUpperCase();
}

function whenText(at: number): string {
  const local = new Date(at - MX_OFFSET);
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const hh = String(local.getUTCHours()).padStart(2, "0");
  const mm = String(local.getUTCMinutes()).padStart(2, "0");
  return `${local.getUTCDate()} ${months[local.getUTCMonth()]} a las ${hh}:${mm}`;
}

export interface VerifyInput {
  store: Store;
  owner: string;
  reading: ReceiptReading | null;
  /** Lo que pey registró en la cuenta de esta persona (solo lo suyo). */
  payments: PeyTransaction[];
  /** Los últimos 4 de su cuenta propia, si la tiene. */
  ownLast4: string | null;
  /** Los 3 primeros dígitos de su CLABE (la clave de su banco), si los tenemos. */
  ownBankCode?: string | null;
  now: number;
  /** El nombre con que se le dice a quien pagó, si el cobro tiene uno. */
  payerLabel?: (charge: Charge) => string;
  /** Los últimos 4 de las otras cuentas que ya le dio a Zaldo para buscar en Banxico. */
  knownLast4?: string[];
}

export type VerdictKind = "real" | "alterado" | "pendiente" | "devuelto" | "no_existe" | "sin_confirmar" | "no_es";

export interface Verdict {
  kind: VerdictKind;
  text: string;
}

/** Señales que este código sí puede comprobar, sin depender del modelo. */
function redFlags(reading: ReceiptReading, ownLast4: string | null, now: number, knownLast4: string[] = []): string[] {
  const flags: string[] = [];
  const at = stampOf(reading);
  if (at !== null && at > now + 2 * HOUR) flags.push("la fecha u hora es posterior a este momento");
  if (at !== null && now - at > 30 * DAY) flags.push("es de hace más de un mes");
  // Sin clave a la vista no es señal de nada: Mercado Pago, Nu y otras apps la dejan en el detalle del movimiento.
  if (reading.trackingKey && !/^[A-Z0-9]{6,30}$/.test(reading.trackingKey)) flags.push("la clave de rastreo no tiene la forma de las de Banxico");
  const to = reading.toAccountLast4;
  if (to && ownLast4 && to !== ownLast4 && !knownLast4.includes(to)) {
    flags.push(`la cuenta que recibe termina en ${to} y la tuya en ${ownLast4}`);
  }
  return flags;
}

/** El veredicto: lo decide lo que pey y el libro saben, no la imagen. */
export function verifyReceipt(input: VerifyInput): Verdict {
  const { reading, payments, now } = input;
  if (!reading || !reading.isReceipt) {
    return {
      kind: "no_es",
      text: "Eso no parece un comprobante de transferencia. Mándame la captura donde se vean el monto, la fecha y la clave de rastreo, y te digo si el pago es real.",
    };
  }
  if (reading.amountCents === null) {
    return {
      kind: "no_es",
      text: "No alcanzo a leer el monto en esa captura. Mándamela completa, sin recortar, y la reviso.",
    };
  }
  const amount = formatMxn(reading.amountCents);
  const key = cleanKey(reading.trackingKey);
  const paid = payments.filter((tx) => tx.status === "PAID");

  // 1. La clave de rastreo es la huella del pago: si pey la tiene, el pago existe.
  const byKey = key ? paid.find((tx) => cleanKey(tx.trackingKey) === key) : undefined;
  if (byKey) {
    if (byKey.amountCents !== reading.amountCents) {
      return {
        kind: "alterado",
        text: `*Ojo, la captura está alterada.* Esa clave de rastreo sí es de un pago que cayó, pero de *${formatMxn(byKey.amountCents)}*, no de ${amount}. Lo que te llegó es ${formatMxn(byKey.amountCents)}.`,
      };
    }
    return { kind: "real", text: realText(amount, byKey) };
  }

  // 2. Sin clave que cruzar: el mismo monto, cobrado cerca de la hora que dice el comprobante.
  const at = stampOf(reading);
  const near = (when: number | null) => when !== null && (at === null ? now - when < 3 * DAY : Math.abs(when - at) < 36 * HOUR);
  const sameAmount = paid.filter((tx) => tx.amountCents === reading.amountCents && near(tx.datePaid ?? tx.dateCreated));
  if (sameAmount.length === 1 && sameAmount[0]) {
    const tx = sameAmount[0];
    const otherKey = key && tx.trackingKey && cleanKey(tx.trackingKey) !== key;
    return {
      kind: "real",
      text: otherKey
        ? `${realText(amount, tx)} Ojo: la clave de rastreo de la captura no es la de ese pago, así que puede ser de otro cliente que pagó lo mismo.`
        : `${realText(amount, tx)} Lo crucé por monto y hora.`,
    };
  }

  const charges = input.store.listCharges(input.owner);
  const ledgerPaid = charges.filter((charge) => charge.status === "paid" && charge.amountCents === reading.amountCents && near(charge.paidAt));
  if (ledgerPaid.length === 1 && ledgerPaid[0]?.paidAt) {
    return {
      kind: "real",
      text: `*Sí cayó.* Tengo registrado un pago de *${amount}* confirmado por CoDi el ${whenText(ledgerPaid[0].paidAt)}.`,
    };
  }

  // 3. El engaño típico: la captura dice que pagó un cobro que CoDi todavía no marca como pagado.
  const open = charges
    .filter(
      (charge) =>
        charge.amountCents === reading.amountCents &&
        (charge.status === "pending" || charge.status === "expired" || charge.status === "awaiting_confirm") &&
        now - charge.createdAt < 3 * DAY,
    )
    .at(-1);
  if (open) {
    const who = input.payerLabel ? input.payerLabel(open) : "";
    return {
      kind: "pendiente",
      text: `*Todavía no cae.* Esa captura dice ${amount}, y tu cobro de *${amount}*${who ? ` ${who}` : ""} sigue *sin pagarse* según CoDi. No entregues nada hasta que te avise «Ya cayó».`,
    };
  }

  // 4. No pasó por Zaldo: se dice qué se leyó, lo raro, y cómo comprobarlo.
  return {
    kind: "sin_confirmar",
    text: unconfirmedText(reading, { ownLast4: input.ownLast4, ownBankCode: input.ownBankCode ?? null, knownLast4: input.knownLast4 ?? [], now }),
  };
}

/** Lo que le falta a una captura para que Banxico la busque. */
export type CepMissing = "rastreo" | "cuenta" | "fecha" | "banco_envia" | "banco_recibe";

export interface UnconfirmedOptions {
  ownLast4: string | null;
  ownBankCode: string | null;
  knownLast4?: string[];
  now: number;
  /** Si se sabe qué falta para preguntarle a Banxico, se pide eso en vez de la guía para hacerlo a mano. */
  missing?: CepMissing[];
  /** La transferencia es dentro del mismo banco: no pasa por SPEI y Banxico no la registra. */
  sameBank?: string | null;
}

/**
 * "No lo puedo confirmar": lo que leyó, las señales que sí puede comprobar, y
 * lo que hace falta para preguntarle a Banxico (o la guía para hacerlo a mano).
 * Nunca da por bueno un pago que no comprobó.
 */
export function unconfirmedText(reading: ReceiptReading, options: UnconfirmedOptions): string {
  const amountCents = reading.amountCents ?? 0;
  const amount = formatMxn(amountCents);
  const at = stampOf(reading);
  const flags = [...redFlags(reading, options.ownLast4, options.now, options.knownLast4 ?? []), ...reading.doubts];
  const read = [
    amount,
    reading.fromBank && reading.toBank ? `${reading.fromBank} → ${reading.toBank}` : reading.fromBank ?? reading.toBank,
    at !== null ? whenText(at) : null,
    reading.toAccountLast4 ? `cuenta que recibe terminada en ${reading.toAccountLast4}` : null,
    reading.trackingKey ? `clave de rastreo ${reading.trackingKey}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lines = [
    "*No lo puedo confirmar desde aquí:* ese pago no pasó por tus cobros de Zaldo.",
    `Lo que leí: ${read}.`,
  ];
  if (flags.length) lines.push("", `Señales raras: ${flags.slice(0, 4).join("; ")}.`);
  else if (options.missing?.length || options.sameBank) {
    lines.push("", "No veo señales de edición, pero una captura bien hecha también se ve así: eso no prueba que el dinero llegó.");
  }
  if (options.sameBank) {
    lines.push(
      "",
      `Es una transferencia dentro de ${options.sameBank}: no pasa por el SPEI, así que Banxico no la registra. Solo se confirma viendo el movimiento en la cuenta que la recibió. No entregues hasta verlo.`,
    );
    return lines.join("\n");
  }
  if (options.missing?.length) {
    const asks = options.missing.map((item) => missingAsk(item, reading));
    lines.push(
      "",
      `Para confirmarlo con Banxico me falta${asks.length > 1 ? "n" : ""}:`,
      ...asks.map((ask) => `• ${ask}`),
      "Mándamelo aquí y lo busco al momento. Mientras, no entregues.",
    );
    return lines.join("\n");
  }
  lines.push(
    "",
    cepGuide({
      date: reading.date,
      trackingKey: reading.trackingKey,
      amountCents,
      fromBank: reading.fromBank,
      toBank: reading.toBank,
      ownBankCode: options.ownBankCode,
      ownLast4: options.ownLast4,
    }),
  );
  return lines.join("\n");
}

function missingAsk(item: CepMissing, reading: ReceiptReading): string {
  switch (item) {
    case "rastreo":
      return `la *clave de rastreo*: viene en el detalle de la transferencia, en la app de quien pagó${reading.fromBank ? ` (${reading.fromBank}, al abrir ese movimiento)` : ""}. Pídesela.`;
    case "cuenta":
      return reading.toAccountLast4
        ? `la cuenta completa que recibió, la que termina en ${reading.toAccountLast4}: la tarjeta (16 dígitos), la CLABE (18) o el celular (10). La guardo para la próxima.`
        : "la cuenta completa que recibió: la tarjeta (16 dígitos), la CLABE (18) o el celular (10). La guardo para la próxima.";
    case "fecha":
      return "la *fecha* del pago (día y mes).";
    case "banco_envia":
      return "el *banco desde el que pagaron*.";
    case "banco_recibe":
      return "el *banco que recibió* el pago.";
  }
}

function realText(amount: string, tx: PeyTransaction): string {
  const when = tx.datePaid ?? tx.dateCreated;
  const from = bankName(tx.payerBankCode);
  const details = [
    when ? `el ${whenText(when)}` : null,
    from ? `desde ${from}${tx.payerClabeLast4 ? ` (cuenta terminada en ${tx.payerClabeLast4})` : ""}` : null,
    tx.trackingKey ? `clave de rastreo ${tx.trackingKey}` : null,
  ].filter(Boolean);
  return `*Sí cayó.* Ese pago de *${amount}* ya está en tu cuenta: lo confirmó CoDi${details.length ? ` ${details.join(", ")}` : ""}.`;
}

export interface CepCheck {
  query: CepQuery;
  result: CepResult;
  /** Los últimos 4 de la cuenta que se buscó. */
  ownLast4: string;
  /** false si se buscó en una cuenta que no es la suya de pey (una que nos dio): se habla de "la cuenta", no de "tu cuenta". */
  mine?: boolean;
}

function dayText(date: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!match) return null;
  const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${Number(match[3])} ${months[Number(match[2]) - 1] ?? ""}`.trim();
}

/** "JUAN PEREZ LOPEZ" → "Juan Perez Lopez": así lo manda Banxico, así se lee mejor. */
function properName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\u0000-\u001f<>*_~`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .replace(/(^|[\s'-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * Lo que dijo el CEP de Banxico, sobre el veredicto que ya había. Si Banxico
 * no contestó (o llegó al límite de consultas), se queda el de antes.
 */
export function cepVerdict(base: Verdict, reading: ReceiptReading, check: CepCheck, now: number): Verdict | null {
  const { query, result } = check;
  const amount = formatMxn(query.amountCents);
  const mine = check.mine !== false;
  const account = `${mine ? "tu cuenta" : "la cuenta"} terminada en`;
  switch (result.kind) {
    case "found": {
      const pay = result.payment;
      if (pay.amountCents !== null && pay.amountCents !== query.amountCents) {
        return {
          kind: "alterado",
          text: `*Ojo, la captura está alterada.* Banxico tiene esa transferencia, pero de *${formatMxn(pay.amountCents)}*, no de ${amount}.`,
        };
      }
      const who = pay.payerName ? `${properName(pay.payerName)} ${mine ? "te pagó" : "pagó"}` : mine ? "Te pagaron" : "Se pagaron";
      const from = pay.payerBank
        ? ` desde ${pay.payerBank}${pay.payerAccountLast4 ? ` (cuenta terminada en ${pay.payerAccountLast4})` : ""}`
        : "";
      const day = dayText(pay.date ?? query.date);
      const when = day ? ` el ${day}${pay.time ? ` a las ${pay.time}` : ""}` : "";
      const lines = [
        `*Sí cayó, lo confirma Banxico.* ${who} *${amount}*${from}${when}, a ${account} ${pay.receiverAccountLast4 ?? check.ownLast4}.`,
        `Clave de rastreo ${pay.trackingKey ?? query.trackingKey}.`,
      ];
      if (base.kind === "pendiente") {
        lines.push("", "No entró por tu cobro de CoDi sino por transferencia: ese cobro sigue abierto. Cancélalo para que no te paguen dos veces.");
      }
      return { kind: "real", text: lines.join("\n") };
    }
    case "no_cep":
      return {
        kind: "pendiente",
        text: mine
          ? `*Todavía no está en tu cuenta.* Banxico tiene la orden de pago de *${amount}*, pero tu banco aún no confirma el abono. Espera unos minutos y reenvíame la captura antes de entregar.`
          : `*Todavía no llega.* Banxico tiene la orden de pago de *${amount}* a ${account} ${check.ownLast4}, pero el banco que recibe aún no confirma el abono. Espera unos minutos y vuelve a preguntarme antes de entregar.`,
      };
    case "returned":
      return {
        kind: "devuelto",
        text: mine
          ? `*Ojo: ese pago se devolvió.* Banxico registró la transferencia de *${amount}*, pero tu banco se la regresó a quien pagó. El dinero no está en tu cuenta: no entregues.`
          : `*Ojo: ese pago se devolvió.* Banxico registró la transferencia de *${amount}* a ${account} ${check.ownLast4}, pero el banco que recibe se la regresó a quien pagó. Ese dinero no llegó: no entregues.`,
      };
    case "not_found": {
      const sender = CEP_INSTITUTIONS[query.emisor] ?? reading.fromBank ?? "su banco";
      const day = query.date.split("-").reverse().join("-");
      const lines = [
        `*Banxico no tiene ese pago.* Busqué en el SPEI la clave de rastreo ${query.trackingKey}, por *${amount}*, de ${sender} a ${account} ${check.ownLast4}, del ${day}, y no existe. No entregues.`,
      ];
      const flags = [...redFlags(reading, check.ownLast4, now), ...reading.doubts];
      if (flags.length) lines.push("", `Señales raras: ${flags.slice(0, 4).join("; ")}.`);
      const at = stampOf(reading);
      lines.push(
        "",
        at !== null && now - at < 20 * 60_000
          ? "Si te pagó hace unos minutos, espera un poco y reenvíamela: a veces Banxico tarda en tenerlo."
          : "Si en la captura la clave o el banco dicen otra cosa, revísalo tú en banxico.org.mx/cep.",
      );
      return { kind: "no_existe", text: lines.join("\n") };
    }
    default:
      return null;
  }
}
