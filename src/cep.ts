/**
 * El CEP de Banxico (banxico.org.mx/cep) es la prueba oficial de que una
 * transferencia SPEI existe: si ahí no aparece, el pago no existe.
 *
 * Banxico no da una API y la consulta lleva captcha, así que Zaldo no la hace
 * por su cuenta: le deja al negocio los datos exactos, con los nombres que usa
 * el formulario de Banxico, para que la consulta le tome segundos y no
 * minutos adivinando qué banco elegir.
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

/** El nombre que usa el CEP para un banco escrito como venga ("BBVA México", "Nu", "Banorte"). */
export function cepInstitutionByName(name: string | null | undefined): string | null {
  if (!name) return null;
  const text = plain(name);
  if (!text) return null;
  for (const [pattern, code] of ALIASES) if (pattern.test(text)) return CEP_INSTITUTIONS[code] ?? null;
  const bare = text.replace(/\b(banco|bank|mexico|s ?a|de|institucion|banca multiple)\b/g, " ").replace(/\s+/g, " ").trim();
  if (bare.length < 3) return null;
  for (const label of Object.values(CEP_INSTITUTIONS)) {
    const own = plain(label);
    if (own === bare || own.startsWith(`${bare} `) || bare.startsWith(`${own} `) || own === text) return label;
  }
  return null;
}

/** El banco de una CLABE: sus 3 primeros dígitos son la clave del banco. */
export function cepInstitutionByClabePrefix(prefix: string | null | undefined): string | null {
  const digits = (prefix ?? "").replace(/\D/g, "").slice(0, 3);
  if (digits.length !== 3) return null;
  const code = Object.keys(CEP_INSTITUTIONS).find((key) => key.endsWith(digits));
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
