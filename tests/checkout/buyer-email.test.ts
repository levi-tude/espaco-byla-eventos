import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  emailDomainAcceptsMail: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.7" }),
}));
vi.mock("botid/server", () => ({ checkBotId: async () => ({ isBot: false }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: mocks.rpc, from: mocks.from }),
}));
vi.mock("@/lib/payments/provider", () => ({
  getPaymentProvider: () => ({ name: "mercadopago" }),
}));
vi.mock("@/lib/email/check-email-domain", () => ({
  emailDomainAcceptsMail: mocks.emailDomainAcceptsMail,
}));

import { startCheckout } from "@/app/eventos/[slug]/checkout/actions";
import {
  BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE,
  BUYER_EMAIL_INVALID_MESSAGE,
  BUYER_EMAIL_MISMATCH_MESSAGE,
} from "@/lib/domain/email";

const input = {
  slug: "show",
  items: [{ ticketTypeId: "20000000-0000-4000-8000-000000000001", qty: 1 }],
  buyer: { name: "Comprador", email: "comprador@example.com" },
  emailConfirm: "comprador@example.com",
  acceptedPrivacy: true,
  acceptedTerms: true,
};

describe("checkout: e-mail do comprador", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.emailDomainAcceptsMail.mockResolvedValue({ ok: true });
    mocks.rpc.mockImplementation((fn: string) =>
      fn === "consume_rate_limit"
        ? Promise.resolve({ data: true, error: null })
        : {
            single: async () => ({ data: { order_id: "pedido" }, error: null }),
          },
    );
    mocks.from.mockImplementation(() => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        maybeSingle: async () => ({
          data: { id: "00000000-0000-4000-8000-000000000001", capacity: 10 },
          error: null,
        }),
      };
      return chain;
    });
  });

  it("recusa e-mail com formato inválido antes de criar o pedido", async () => {
    const result = await startCheckout({
      ...input,
      buyer: { ...input.buyer, email: "glaucia@gmail" },
      emailConfirm: "glaucia@gmail",
    });
    expect(result).toEqual({ error: BUYER_EMAIL_INVALID_MESSAGE });
    expect(mocks.emailDomainAcceptsMail).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("recusa quando a confirmação não coincide", async () => {
    const result = await startCheckout({
      ...input,
      emailConfirm: "outro@example.com",
    });
    expect(result).toEqual({ error: BUYER_EMAIL_MISMATCH_MESSAGE });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("recusa domínio inexistente informado pelo DNS", async () => {
    mocks.emailDomainAcceptsMail.mockResolvedValue({
      ok: false,
      error: BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE,
    });
    const result = await startCheckout({
      ...input,
      buyer: { ...input.buyer, email: "fulana@gmial.com" },
      emailConfirm: "fulana@gmial.com",
    });
    expect(result).toEqual({ error: BUYER_EMAIL_DOMAIN_UNKNOWN_MESSAGE });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("aceita confirmação com maiúsculas e espaços diferentes", async () => {
    const result = await startCheckout({
      ...input,
      emailConfirm: "  Comprador@Example.COM ",
    });
    expect(result).toEqual({ publicToken: expect.any(String) });
    expect(mocks.rpc).toHaveBeenCalled();
  });
});
