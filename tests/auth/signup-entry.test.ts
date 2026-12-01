import { beforeEach, describe, expect, it, vi } from "vitest";

import { ActionError } from "@/lib/action-result";

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  adminRpc: vi.fn(),
  cookieSet: vi.fn(),
  startLoginVerification: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile" }),
  cookies: async () => ({ set: mocks.cookieSet }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => ({
    auth: { signInWithPassword: mocks.signInWithPassword, signOut: mocks.signOut },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: mocks.adminRpc }) }));
vi.mock("@/lib/auth/login-verification", () => ({ startLoginVerification: mocks.startLoginVerification }));

import { postSignupDestination, sessionIdFromAccessToken } from "@/lib/auth/session-claims";
import { enterOrganizerAreaAfterSignup } from "@/lib/auth/signup-entry";

const USER_ID = "00000000-0000-4000-8000-0000000000aa";
const SESSION_ID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const TOKEN_HASH = "a".repeat(64);

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part(payload)}.assinatura`;
}

const input = {
  tokenHash: TOKEN_HASH,
  userId: USER_ID,
  email: "fulana@exemplo.com",
  password: "Maracuja-azul-2026",
  remember: false,
  destination: "/organizador?bemvindo=1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.signInWithPassword.mockResolvedValue({
    data: { user: { id: USER_ID }, session: { access_token: jwt({ sub: USER_ID, session_id: SESSION_ID }) } },
    error: null,
  });
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.adminRpc.mockResolvedValue({ data: "ok", error: null });
  mocks.startLoginVerification.mockResolvedValue({ next: "/organizador/verificar" });
});

describe("sessionIdFromAccessToken", () => {
  it("lê o session_id do token devolvido pelo Auth", () => {
    expect(sessionIdFromAccessToken(jwt({ session_id: SESSION_ID.toUpperCase() }))).toBe(SESSION_ID);
  });

  it.each([undefined, 42, "", "a.b", "a.b.c", jwt({ session_id: "nao-e-uuid" }), jwt({ sub: USER_ID })])(
    "token sem sessão válida (%s) → null",
    (token) => {
      expect(sessionIdFromAccessToken(token)).toBeNull();
    },
  );
});

describe("postSignupDestination", () => {
  it("com evento atribuído vai direto para ele; sem, para o painel", () => {
    expect(postSignupDestination("00000000-0000-4000-8000-0000000000E1")).toBe(
      "/organizador/eventos/00000000-0000-4000-8000-0000000000e1?bemvindo=1",
    );
    expect(postSignupDestination(null)).toBe("/organizador?bemvindo=1");
    expect(postSignupDestination("../../equipe")).toBe("/organizador?bemvindo=1");
  });
});

describe("enterOrganizerAreaAfterSignup", () => {
  it("entra no servidor e verifica a sessão nova uma vez, sem mandar código", async () => {
    expect(await enterOrganizerAreaAfterSignup(input)).toBe("/organizador?bemvindo=1");
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({ email: "fulana@exemplo.com", password: "Maracuja-azul-2026" });
    expect(mocks.adminRpc).toHaveBeenCalledWith("verify_signup_session", {
      p_token_hash: TOKEN_HASH,
      p_user_id: USER_ID,
      p_session_id: SESSION_ID,
      p_device_token: null,
      p_device_label: null,
    });
    expect(mocks.startLoginVerification).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("lembrar o aparelho: manda só o token novo ao banco e grava o cookie httpOnly da área", async () => {
    expect(await enterOrganizerAreaAfterSignup({ ...input, remember: true })).toBe("/organizador?bemvindo=1");
    const args = mocks.adminRpc.mock.calls[0][1] as Record<string, string>;
    expect(args.p_device_token).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(args.p_device_label).toBeTruthy();
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      "byla_org_aparelho",
      args.p_device_token,
      expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/organizador", maxAge: 30 * 24 * 60 * 60 }),
    );
  });

  it("banco recusa (fora da janela, já usado, outra sessão): cai no fluxo normal do código", async () => {
    mocks.adminRpc.mockResolvedValue({ data: "recusado", error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enterOrganizerAreaAfterSignup({ ...input, remember: true })).toBe("/organizador/verificar");
    expect(mocks.startLoginVerification).toHaveBeenCalledWith("organizador");
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("token sem session_id: não chama o banco e cai no fluxo do código", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: USER_ID }, session: { access_token: jwt({ sub: USER_ID }) } },
      error: null,
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enterOrganizerAreaAfterSignup(input)).toBe("/organizador/verificar");
    expect(mocks.adminRpc).not.toHaveBeenCalled();
  });

  it("fluxo do código também falha: encerra a sessão deste navegador e devolve null", async () => {
    mocks.adminRpc.mockResolvedValue({ data: "recusado", error: null });
    mocks.startLoginVerification.mockRejectedValue(new ActionError("Não foi possível entrar."));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enterOrganizerAreaAfterSignup(input)).toBeNull();
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("senha recusada ou outra conta: não verifica nada e devolve null", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error: { message: "x" } });
    expect(await enterOrganizerAreaAfterSignup(input)).toBeNull();

    mocks.signInWithPassword.mockResolvedValue({
      data: { user: { id: "00000000-0000-4000-8000-0000000000bb" }, session: { access_token: jwt({ session_id: SESSION_ID }) } },
      error: null,
    });
    expect(await enterOrganizerAreaAfterSignup(input)).toBeNull();
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(mocks.adminRpc).not.toHaveBeenCalled();
  });

  it("nunca lança (a conta já existe) e não registra senha, e-mail nem token", async () => {
    mocks.adminRpc.mockRejectedValue(new Error("rede caiu"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await enterOrganizerAreaAfterSignup(input)).toBeNull();
    const logged = JSON.stringify(log.mock.calls);
    for (const secret of ["Maracuja-azul-2026", "fulana@exemplo.com", TOKEN_HASH, SESSION_ID]) {
      expect(logged).not.toContain(secret);
    }
  });
});
