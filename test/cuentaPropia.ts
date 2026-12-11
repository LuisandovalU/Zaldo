/**
 * En las pruebas, el negocio de ejemplo ya registró su cuenta y está activa:
 * es el caso real de quien le cobra a sus clientes. Sin cuenta propia solo se
 * cobra a sí mismo (lo prohíben las reglas: concentrar pagos de terceros), y
 * eso se prueba aparte, pidiendo el modo demo o la cuenta compartida.
 */
import type { AppConfig } from "../src/config.js";
import type { Store } from "../src/store.js";

export function withOwnAccount(store: Store, owners: string[], over: Partial<AppConfig> = {}): void {
  if ("testMaxCents" in over || "peyBankAccountId" in over) return;
  for (const owner of owners) {
    const profile = store.getProfile(owner);
    if (profile.bank) continue;
    store.setProfile({
      ...profile,
      bank: { id: `01CUENTA${owner.slice(-4)}`, last4: owner.slice(-4), holder: "Negocio", status: "ACTIVE", error: null, registeredAt: 0 },
    });
  }
}

/** Quien todavía no registra su cuenta: el modo demo. */
export function withoutAccount(store: Store, owner: string): void {
  const { bank: _bank, ...profile } = store.getProfile(owner);
  store.setProfile(profile);
}
