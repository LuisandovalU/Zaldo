/**
 * El CEP de Banxico (banxico.org.mx/cep) es la prueba oficial de que una
 * transferencia SPEI existe: si ahí no aparece, el pago no existe.
 *
 * Banxico no da una API, pero su consulta pública (valida.do y descarga.do)
 * contesta lo mismo a Zaldo que a una persona en el navegador: si el pago
 * existe, regresa el XML del CEP con quién pagó, desde qué banco, el monto y
 * la hora. Zaldo lo consulta solo cuando el negocio le reenvía una captura que
 * no pasó por sus cobros. Si la consulta no se puede (faltan datos, Banxico no
 * contesta o llegó al límite), le deja al negocio los datos exactos para que
 * la haga él en un minuto.
 */
import { formatMxn } from "./money.js";

/** El catálogo de instituciones del CEP (instituciones.do), tal como lo muestra el formulario. */
export const CEP_INSTITUTIONS: Record<string, string> = {
  "40133": "ACTINVER", "40062": "AFIRME", "90721": "albo", "90660": "Altor", "90706": "ARCUS FI",
  "90659": "ASP INTEGRA OPC", "40127": "AZTECA", "37166": "BaBien", "40030": "BAJIO", "40002": "BANAMEX",
  "40154": "BANCO COVALTO", "37006": "BANCOMEXT", "40137": "BANCOPPEL", "40160": "BANCO S3", "40152": "BANCREA",
  "37019": "BANJERCITO", "40147": "BANKAOOL", "40106": "BANK OF AMERICA", "40159": "BANK OF CHINA",
  "37009": "BANOBRAS", "40072": "BANORTE", "40058": "BANREGIO", "40060": "BANSI", "40129": "BARCLAYS",
  "40145": "BBASE", "40012": "BBVA MEXICO", "40112": "BMONEX", "90677": "CAJA POP MEXICA",
  "90683": "CAJA TELEFONIST", "90715": "CASHI CUENTA", "40124": "CITI MEXICO", "90730": "Clip",
  "40130": "COMPARTAMOS", "40140": "CONSUBANCO", "90725": "COOPDESARROLLO", "90652": "CREDICAPITAL",
  "90688": "CREDICLUB", "90680": "CRISTOBAL COLON", "90723": "Cuenca", "90729": "Dep y Pag Dig",
  "40151": "DONDE", "90616": "FINAMEX", "90634": "FINCOMUN", "90734": "FINCO PAY", "90738": "FINTOC",
  "90699": "FONDEADORA", "90685": "FONDO (FIRA)", "90601": "GBM", "40167": "HEY BANCO",
  "37168": "HIPOTECARIA FED", "40021": "HSBC", "40155": "ICBC", "40036": "INBURSA", "40150": "INMOBILIARIO",
  "40136": "INTERCAM BANCO", "40059": "INVEX", "40110": "JP MORGAN", "40128": "KAPITAL", "90661": "KLAR",
  "90653": "KUSPIT", "90670": "LIBERTAD", "90602": "MASARI", "90722": "Mercado Pago W", "90720": "MexPago",
  "40042": "MIFEL", "40158": "MIZUHO BANK", "90600": "MONEXCB", "40108": "MUFG", "40132": "MULTIVA BANCO",
  "37135": "NAFIN", "40638": "NUBANK", "90710": "NVIO", "40148": "PAGATODO", "90732": "Peibo",
  "90714": "PPBALANCEMX", "90620": "PROFUTURO", "40170": "REVOLUT BANK", "40156": "SABADELL",
  "40014": "SANTANDER", "40044": "SCOTIABANK", "40157": "SHINHAN", "90728": "SPIN BY OXXO", "90646": "STP",
  "90703": "TESORED", "90684": "TRANSFER", "90727": "TRANSFER DIRECT", "90631": "TRF", "40138": "UALA",
  "90656": "UNAGRA", "90617": "VALMEX", "90605": "VALUE", "40113": "VE POR MAS", "40141": "VOLKSWAGEN",
};

/** Cómo le dice la gente (o su app) al banco, cuando no se parece al nombre del catálogo. */
const ALIASES: [RegExp, string][] = [
  [/\b(bbva|bancomer)\b/, "40012"],
  [/\b(citi ?banamex|banamex)\b/, "40002"],
  [/\bciti\b/, "40124"],
  [/\b(nu|nubank|nu mexico)\b/, "40638"],
  [/\bmercado ?pago\b/, "90722"],
  [/\b(spin|oxxo)\b/, "90728"],
  [/\bazteca\b/, "40127"],
  [/\b(bajio|banbajio)\b/, "40030"],
  [/\bcoppel\b/, "40137"],
  [/\bhey\b/, "40167"],
  [/\b(bienestar|bansefi|babien)\b/, "37166"],
  [/\bscotia/, "40044"],
  [/\b(ualá|uala)\b/, "40138"],
  [/\bklar\b/, "90661"],
  [/\bfondeadora\b/, "90699"],
  [/\bmonex\b/, "40112"],
  [/\bbanorte\b/, "40072"],
  [/\bsantander\b/, "40014"],
];

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** La clave del CEP de un banco escrito como venga ("BBVA México", "Nu", "Banorte"). */
export function cepCodeByName(name: string | null | undefined): string | null {
  if (!name) return null;
  const text = plain(name);
  if (!text) return null;
  for (const [pattern, code] of ALIASES) if (pattern.test(text)) return code;
  const bare = text.replace(/\b(banco|bank|mexico|s ?a|de|institucion|banca multiple)\b/g, " ").replace(/\s+/g, " ").trim();
  if (bare.length < 3) return null;
  for (const [code, label] of Object.entries(CEP_INSTITUTIONS)) {
    const own = plain(label);
    if (own === bare || own.startsWith(`${bare} `) || bare.startsWith(`${own} `) || own === text) return code;
  }
  return null;
}

/** La clave del CEP del banco de una CLABE: sus 3 primeros dígitos son la clave del banco. */
export function cepCodeByClabePrefix(prefix: string | null | undefined): string | null {
  const digits = (prefix ?? "").replace(/\D/g, "").slice(0, 3);
  if (digits.length !== 3) return null;
  return Object.keys(CEP_INSTITUTIONS).find((key) => key.endsWith(digits)) ?? null;
}

/** El nombre que usa el formulario del CEP para un banco escrito como venga. */
export function cepInstitutionByName(name: string | null | undefined): string | null {
  const code = cepCodeByName(name);
  return code ? (CEP_INSTITUTIONS[code] ?? null) : null;
}

/** El nombre que usa el formulario del CEP para el banco de una CLABE. */
export function cepInstitutionByClabePrefix(prefix: string | null | undefined): string | null {
  const code = cepCodeByClabePrefix(prefix);
  return code ? (CEP_INSTITUTIONS[code] ?? null) : null;
}

export interface CepGuideInput {
  /** YYYY-MM-DD, como lo dice el comprobante. */
  date: string | null;
  trackingKey: string | null;
  amountCents: number;
  fromBank: string | null;
  toBank: string | null;
  /** Los 3 primeros dígitos de la CLABE del negocio, si los registró con Zaldo. */
  ownBankCode: string | null;
  ownLast4: string | null;
}

/** Los datos para pegar en el CEP, renglón por renglón. */
export function cepGuide(input: CepGuideInput): string {
  const date = input.date ? input.date.split("-").reverse().join("-") : "la del comprobante";
  const sender = cepInstitutionByName(input.fromBank);
  const receiver = cepInstitutionByClabePrefix(input.ownBankCode) ?? cepInstitutionByName(input.toBank);
  const account = input.ownLast4 ? `tu CLABE (la que termina en ${input.ownLast4})` : "tu CLABE, o el número de tarjeta o celular donde te pagaron";
  const lines = [
    "Compruébalo en el CEP de Banxico, toma un minuto: banxico.org.mx/cep",
    `• Fecha de operación: ${date}`,
    `• Clave de rastreo: ${input.trackingKey ?? "la que diga el comprobante (pídesela a quien pagó)"}`,
    `• Institución emisora: ${sender ?? (input.fromBank ? `la de ${input.fromBank}` : "el banco de quien te pagó")}`,
    `• Institución receptora: ${receiver ?? "tu banco"}`,
    `• Cuenta beneficiaria: ${account}`,
    `• Monto: ${(input.amountCents / 100).toFixed(2)}`,
    `Si Banxico dice que no encontró la operación, ese pago de ${formatMxn(input.amountCents)} no existe: no entregues.`,
  ];
  return lines.join("\n");
}

// ── La consulta a Banxico ──────────────────────────────────────────────────

export const CEP_BASE = "https://www.banxico.org.mx/cep";

export interface CepQuery {
  /** YYYY-MM-DD: el día en que se hizo el pago. */
  date: string;
  trackingKey: string;
  /** Claves del catálogo del CEP (40012, 90722…). */
  emisor: string;
  receptor: string;
  /** La cuenta que recibió: CLABE, tarjeta o celular. */
  account: string;
  amountCents: number;
}

/** Lo que dice el CEP de un pago que sí existe. */
export interface CepPayment {
  date: string | null;
  time: string | null;
  trackingKey: string | null;
  amountCents: number | null;
  payerName: string | null;
  payerBank: string | null;
  payerAccountLast4: string | null;
  receiverBank: string | null;
  receiverAccountLast4: string | null;
}

export type CepResult =
  | { kind: "found"; payment: CepPayment }
  /** SPEI tiene la orden, pero el banco que recibe todavía no confirma el abono. */
  | { kind: "no_cep" }
  /** El pago existió, pero el banco que recibe lo regresó. */
  | { kind: "returned" }
  | { kind: "not_found" }
  | { kind: "limit" }
  | { kind: "error"; message: string };

export type CepLookup = (query: CepQuery) => Promise<CepResult>;

const NOT_FOUND = [
  "El SPEI no ha recibido una orden de pago que cumpla con el criterio de búsqueda especificado",
  "No se encontró ningún pago con la información proporcionada",
  "Operación no encontrada",
];
const NO_CEP = "Con la información proporcionada se identificó el siguiente pago";

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
    Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", uuml: "ü",
  };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return named[name] ?? whole;
  });
}

function attributes(xml: string, tag: string): Record<string, string> | null {
  const match = new RegExp(`<${tag}\\b([^>]*)>`).exec(xml);
  if (!match?.[1]) return null;
  const out: Record<string, string> = {};
  for (const [, name, value] of match[1].matchAll(/([A-Za-z_][\w.-]*)="([^"]*)"/g)) {
    if (name) out[name] = decodeEntities(value ?? "").trim();
  }
  return out;
}

function last4(value: string | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

/** El XML del CEP (SPEI_Tercero), en lo que le sirve al negocio. */
export function parseCepXml(xml: string): CepPayment | null {
  const root = attributes(xml, "SPEI_Tercero");
  if (!root) return null;
  const to = attributes(xml, "Beneficiario") ?? {};
  const from = attributes(xml, "Ordenante") ?? {};
  const amount = Number((to.MontoPago ?? "").replace(/[,\s]/g, ""));
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(root.FechaOperacion ?? "") ? (root.FechaOperacion ?? null) : null,
    time: /^\d{2}:\d{2}/.test(root.Hora ?? "") ? (root.Hora ?? "").slice(0, 5) : null,
    trackingKey: root.claveRastreo || null,
    amountCents: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null,
    payerName: from.Nombre || null,
    payerBank: from.BancoEmisor || null,
    payerAccountLast4: last4(from.Cuenta),
    receiverBank: to.BancoReceptor || null,
    receiverAccountLast4: last4(to.Cuenta),
  };
}

/** Las cookies de sesión de una respuesta, para la siguiente petición. */
function sessionCookies(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const raw = headers.getSetCookie?.() ?? (response.headers.get("set-cookie") ?? "").split(/,(?=\s*[A-Za-z0-9_.-]+=)/);
  return raw
    .map((cookie) => cookie.split(";")[0]?.trim() ?? "")
    .filter(Boolean)
    .join("; ");
}

function limited(text: string): boolean {
  return /excedido el n(ú|&uacute;)mero m(á|&aacute;)ximo/i.test(text);
}

/**
 * Consulta el CEP como lo hace el formulario de banxico.org.mx/cep: valida.do
 * dice si el pago existe y, si existe, descarga.do (con la misma sesión) da el
 * XML firmado por Banxico.
 */
export function banxicoCep(fetcher: typeof fetch = fetch, base = CEP_BASE): CepLookup {
  return async (query) => {
    const headers = {
      "User-Agent": "Mozilla/5.0 (compatible; Zaldo)",
      "X-Requested-With": "XMLHttpRequest",
      Referer: `${base}/`,
    };
    const form = new URLSearchParams({
      tipoCriterio: "T",
      fecha: query.date.split("-").reverse().join("-"),
      criterio: query.trackingKey,
      emisor: query.emisor,
      receptor: query.receptor,
      cuenta: query.account,
      receptorParticipante: "0",
      monto: (query.amountCents / 100).toFixed(2),
      captcha: "c",
      tipoConsulta: "1",
    });
    try {
      const check = await fetcher(`${base}/valida.do`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
        signal: AbortSignal.timeout(30_000),
      });
      const page = await check.text();
      if (!check.ok) return { kind: "error", message: `valida ${check.status}` };
      if (limited(page)) return { kind: "limit" };
      const text = decodeEntities(page);
      if (text.includes(NO_CEP)) return { kind: "no_cep" };
      if (NOT_FOUND.some((message) => text.includes(message))) return { kind: "not_found" };
      // Ojo: "operacionesDevueltas" sale en el JavaScript de toda respuesta; solo cuenta como clase de un elemento.
      if (/class="[^"]*\boperacionesDevueltas\b/.test(page)) return { kind: "returned" };
      if (/meta:stats=ERR/.test(page)) return { kind: "error", message: "datos incompletos" };

      const cookie = sessionCookies(check);
      const download = await fetcher(`${base}/descarga.do?formato=XML`, {
        headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) },
        signal: AbortSignal.timeout(30_000),
      });
      const xml = await download.text();
      if (!download.ok) return { kind: "error", message: `descarga ${download.status}` };
      if (limited(xml)) return { kind: "limit" };
      const payment = parseCepXml(xml);
      if (!payment) return { kind: "error", message: "sin XML" };
      return { kind: "found", payment };
    } catch (error) {
      return { kind: "error", message: error instanceof Error ? error.message : "error" };
    }
  };
}
