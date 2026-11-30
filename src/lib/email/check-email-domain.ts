import "server-only";

import { promises as dns } from "node:dns";

import {
  BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE,
  buyerEmailDomain,
} from "@/lib/domain/email";

export const EMAIL_DOMAIN_DNS_TIMEOUT_MS = 2_000;

export type DnsLookups = {
  resolveMx: (
    domain: string,
  ) => Promise<Array<{ exchange: string; priority: number }>>;
  resolve4: (domain: string) => Promise<string[]>;
};

export type EmailDomainCheck = { ok: true } | { ok: false; error: string };

const defaultLookups: DnsLookups = {
  resolveMx: (domain) => dns.resolveMx(domain),
  resolve4: (domain) => dns.resolve4(domain),
};

/**
 * Confere se o domínio do e-mail recebe mensagem (MX, ou A se não houver MX).
 * Sem resposta a tempo ou erro transitório: deixa passar. Domínio inexistente: recusa.
 */
export async function emailDomainAcceptsMail(
  email: string,
  lookups: DnsLookups = defaultLookups,
  timeoutMs = EMAIL_DOMAIN_DNS_TIMEOUT_MS,
): Promise<EmailDomainCheck> {
  const domain = buyerEmailDomain(email);
  if (!domain) return { ok: false, error: BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE };

  const deadline = Date.now() + timeoutMs;
  const mx = await lookup(lookups.resolveMx, domain, deadline);
  if (mx.kind === "timeout" || mx.kind === "error") return { ok: true };
  if (mx.kind === "ok" && mx.value.length > 0) return { ok: true };

  const addresses = await lookup(lookups.resolve4, domain, deadline);
  if (addresses.kind === "timeout" || addresses.kind === "error")
    return { ok: true };
  if (addresses.kind === "ok" && addresses.value.length > 0)
    return { ok: true };
  return { ok: false, error: BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE };
}

type LookupResult<T> =
  | { kind: "ok"; value: T }
  | { kind: "missing" }
  | { kind: "timeout" }
  | { kind: "error" };

async function lookup<T>(
  fn: (domain: string) => Promise<T>,
  domain: string,
  deadline: number,
): Promise<LookupResult<T>> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { kind: "timeout" };
  try {
    const value = await withTimeout(fn(domain), remaining);
    return { kind: "ok", value };
  } catch (error) {
    if (isTimeout(error)) return { kind: "timeout" };
    if (isMissingDomain(error)) return { kind: "missing" };
    return { kind: "error" };
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error("timeout");
          error.name = "TimeoutError";
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  const name = "name" in error ? String(error.name) : "";
  return code === "ETIMEOUT" || name === "TimeoutError";
}

function isMissingDomain(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  const code = String(error.code);
  return code === "ENOTFOUND" || code === "ENODATA";
}
