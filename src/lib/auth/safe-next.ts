/** Destino interno depois do login do organizador. Nunca aceita URL externa. */

const ORIGIN = "https://acdheventos.com.br";
const PREFIX = "/organizador";
const MAX_LENGTH = 200;

const LOGIN = `${PREFIX}/entrar`;
const VERIFY = `${PREFIX}/verificar`;

/** Caminho interno começando com /organizador, sem query, hash ou redirecionamento aberto. */
export function safeOrganizerNext(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (!raw.startsWith(PREFIX)) return null;
  if (raw.startsWith("//") || raw.includes("\\") || raw.includes("://") || raw.includes("%")) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw, ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== ORIGIN || url.username || url.password || url.hash || url.search) return null;
  if (url.pathname !== raw) return null;

  const path = url.pathname;
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return null;
  if (path === LOGIN || path === VERIFY || path.includes("//")) return null;

  const parts = path.split("/");
  if (parts.some((part) => part === "." || part === "..")) return null;
  if (!/^[-/a-zA-Z0-9]+$/.test(path)) return null;
  return path;
}

export function withOrganizerNextQuery(path: string, next: string | null): string {
  if (!next || next === PREFIX) return path;
  const url = new URL(path, ORIGIN);
  url.searchParams.set("next", next);
  return `${url.pathname}${url.search}`;
}

/**
 * Se o login ainda precisa do código, o `next` vai junto para a tela de verificação.
 * Se já pode entrar, vai direto para o destino seguro (ou para “Meus eventos”).
 */
export function applyOrganizerLoginNext(destination: string, rawNext: unknown): string {
  const safe = safeOrganizerNext(rawNext);
  if (!safe) return destination;

  let url: URL;
  try {
    url = new URL(destination, ORIGIN);
  } catch {
    return destination;
  }
  if (url.origin !== ORIGIN) return destination;

  if (url.pathname === VERIFY) {
    url.searchParams.set("next", safe);
    return `${url.pathname}${url.search}`;
  }
  if (url.pathname === PREFIX) return safe;
  return destination;
}
