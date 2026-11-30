import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE } from "@/lib/domain/email";
import {
  emailDomainAcceptsMail,
  type DnsLookups,
} from "@/lib/email/check-email-domain";

function dnsError(code: string) {
  const error = new Error(code) as Error & { code: string };
  error.code = code;
  return error;
}

describe("checagem de domínio de e-mail", () => {
  it("aceita quando há registro MX", async () => {
    const lookups: DnsLookups = {
      resolveMx: async () => [{ exchange: "smtp.gmail.com", priority: 5 }],
      resolve4: async () => {
        throw new Error("não deveria consultar A");
      },
    };
    await expect(
      emailDomainAcceptsMail("fulana@gmail.com", lookups),
    ).resolves.toEqual({ ok: true });
  });

  it("cai no A quando não há MX e aceita se o A existir", async () => {
    const lookups: DnsLookups = {
      resolveMx: async () => {
        throw dnsError("ENODATA");
      },
      resolve4: async () => ["93.184.216.34"],
    };
    await expect(
      emailDomainAcceptsMail("fulana@example.com", lookups),
    ).resolves.toEqual({
      ok: true,
    });
  });

  it("recusa domínio inexistente (ENOTFOUND no MX e no A)", async () => {
    const lookups: DnsLookups = {
      resolveMx: async () => {
        throw dnsError("ENOTFOUND");
      },
      resolve4: async () => {
        throw dnsError("ENOTFOUND");
      },
    };
    await expect(
      emailDomainAcceptsMail("fulana@gmial.com", lookups),
    ).resolves.toEqual({
      ok: false,
      error: BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE,
    });
  });

  it("deixa passar se o DNS estoura o tempo", async () => {
    const lookups: DnsLookups = {
      resolveMx: () => new Promise(() => {}),
      resolve4: async () => {
        throw new Error("não deveria consultar A");
      },
    };
    await expect(
      emailDomainAcceptsMail("fulana@gmail.com", lookups, 20),
    ).resolves.toEqual({
      ok: true,
    });
  });

  it("deixa passar em erro transitório do DNS", async () => {
    const lookups: DnsLookups = {
      resolveMx: async () => {
        throw dnsError("ESERVFAIL");
      },
      resolve4: async () => {
        throw new Error("não deveria consultar A");
      },
    };
    await expect(
      emailDomainAcceptsMail("fulana@gmail.com", lookups),
    ).resolves.toEqual({ ok: true });
  });
});
