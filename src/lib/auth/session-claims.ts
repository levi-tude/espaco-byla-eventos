const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lê o `session_id` do token de acesso que o próprio Supabase Auth acabou de devolver ao
 * servidor (login com senha). Não confere assinatura: não serve para tokens vindos do
 * navegador. O banco confere de novo que a sessão existe e é da conta.
 */
export function sessionIdFromAccessToken(token: unknown): string | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (typeof payload !== "object" || payload === null) return null;
    const sid = (payload as { session_id?: unknown }).session_id;
    return typeof sid === "string" && UUID_PATTERN.test(sid) ? sid.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Destino logo depois do cadastro: o evento ligado ao convite ou o painel, com boas-vindas. */
export function postSignupDestination(assignedEventId: unknown): string {
  if (typeof assignedEventId === "string" && UUID_PATTERN.test(assignedEventId)) {
    return `/organizador/eventos/${assignedEventId.toLowerCase()}?bemvindo=1`;
  }
  return "/organizador?bemvindo=1";
}
