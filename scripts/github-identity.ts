/**
 * Dentro de una GitHub Action, la identidad firmada de esa ejecución (OIDC).
 *
 * Es lo que usa la Action de publicar en vez de un token guardado: el servidor
 * la acepta solo si viene del repo privado del dueño, rama main (en la
 * plataforma: web/zaldoDeploy.ts). Fuera de una Action, o sin el permiso
 * `id-token: write`, devuelve null y los scripts piden el token de .env.
 */
export const DEPLOY_AUDIENCE = "zaldo-publish";

export async function githubIdentity(audience: string = DEPLOY_AUDIENCE): Promise<string | null> {
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL?.trim();
  const bearer = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN?.trim();
  if (!url || !bearer) return null;
  const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}audience=${encodeURIComponent(audience)}`, {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) throw new Error(`GitHub no dio la identidad de la Action (${res.status})`);
  const body = (await res.json()) as { value?: string };
  return body.value?.trim() || null;
}
