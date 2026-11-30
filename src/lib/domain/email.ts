/** Padrão já usado no envio de e-mails do site: local, domínio e sufixo com tamanho limitado. */
export const BUYER_EMAIL_PATTERN =
  /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[^\s@<>]{2,24}$/;

export const BUYER_EMAIL_REQUIRED_MESSAGE =
  "Preencha nome e e-mail para continuar.";
export const BUYER_EMAIL_INVALID_MESSAGE =
  "Digite um e-mail válido, como nome@gmail.com.";
export const BUYER_EMAIL_MISMATCH_MESSAGE =
  "Os e-mails não coincidem. Digite de novo para confirmar.";
export const BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE =
  "Este domínio de e-mail não existe. Confira se digitou certo.";

export const COMMON_EMAIL_DOMAINS = [
  "gmail.com",
  "hotmail.com",
  "outlook.com",
  "yahoo.com",
  "icloud.com",
  "live.com",
  "bol.com.br",
  "uol.com.br",
  "terra.com.br",
] as const;

/** Erros comuns de digitação no Brasil; a tela só sugere, não bloqueia. */
const DOMAIN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cm": "gmail.com",
  "gmail.comm": "gmail.com",
  "gmail.com.br": "gmail.com",
  "hotmal.com": "hotmail.com",
  "hotmial.com": "hotmail.com",
  "hotmai.com": "hotmail.com",
  "hotmail.co": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "hotmail.cm": "hotmail.com",
  "hotmail.com.br": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.co": "outlook.com",
  "outlook.con": "outlook.com",
  "outlook.com.br": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yahoo.co": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "iclod.com": "icloud.com",
  "icoud.com": "icloud.com",
  "iclould.com": "icloud.com",
  "icloud.co": "icloud.com",
  "icloud.con": "icloud.com",
  "live.co": "live.com",
  "live.con": "live.com",
  "bol.con": "bol.com.br",
  "uol.con": "uol.com.br",
  "terra.con": "terra.com.br",
};

export function normalizeBuyerEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidBuyerEmail(value: string): boolean {
  return BUYER_EMAIL_PATTERN.test(normalizeBuyerEmail(value));
}

export function emailsMatch(email: string, confirmation: string): boolean {
  const left = normalizeBuyerEmail(email);
  const right = normalizeBuyerEmail(confirmation);
  return left.length > 0 && left === right;
}

export function buyerEmailDomain(value: string): string | null {
  const email = normalizeBuyerEmail(value);
  if (!isValidBuyerEmail(email)) return null;
  return email.slice(email.lastIndexOf("@") + 1);
}

/**
 * Se o domínio parece um erro comum, devolve o e-mail corrigido.
 * Não sugere quando o domínio já é um dos conhecidos.
 */
export function suggestEmailCorrection(value: string): string | null {
  const email = normalizeBuyerEmail(value);
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!local || !domain) return null;
  if ((COMMON_EMAIL_DOMAINS as readonly string[]).includes(domain)) return null;

  const aliased = DOMAIN_TYPOS[domain] ?? fixCommonTldTypo(domain);
  if (aliased && aliased !== domain) return `${local}@${aliased}`;

  const nearest = nearestKnownDomain(domain);
  return nearest ? `${local}@${nearest}` : null;
}

function fixCommonTldTypo(domain: string): string | null {
  const fixed = domain.replace(/\.(con|cm|cpm|comm)$/u, ".com");
  if (fixed === domain) return null;
  if ((COMMON_EMAIL_DOMAINS as readonly string[]).includes(fixed)) return fixed;
  const withBr = `${fixed}.br`;
  if ((COMMON_EMAIL_DOMAINS as readonly string[]).includes(withBr))
    return withBr;
  return null;
}

function nearestKnownDomain(domain: string): string | null {
  let best: string | null = null;
  let bestDistance = 3;
  for (const known of COMMON_EMAIL_DOMAINS) {
    const distance = levenshtein(domain, known);
    if (distance > 0 && distance < bestDistance) {
      best = known;
      bestDistance = distance;
    }
  }
  // Domínios curtos (live.com) só sugerem com 1 letra de diferença.
  if (best && bestDistance === 2 && best.length <= 8) return null;
  return best;
}

function levenshtein(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const prev = new Array<number>(cols);
  const curr = new Array<number>(cols);
  for (let j = 0; j < cols; j += 1) prev[j] = j;
  for (let i = 1; i < rows; i += 1) {
    curr[0] = i;
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j < cols; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}
