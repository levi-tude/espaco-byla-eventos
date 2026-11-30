import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  startLoginVerification: vi.fn(),
  rpc: vi.fn(),
  headers: new Headers({ "x-real-ip": "203.0.113.40" }),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => mocks.headers,
}));
vi.mock("next/navigation", () => ({
  redirect: (destination: string) => {
    const error = new Error(`NEXT_REDIRECT:${destination}`);
    (error as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${destination};307`;
    throw error;
  },
}));
vi.mock("@/lib/auth/login-verification", () => ({
  startLoginVerification: mocks.startLoginVerification,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async () => ({
    auth: {
      signInWithPassword: mocks.signInWithPassword,
      signOut: mocks.signOut,
    },
  }),
}));

import { organizerPasswordLoginAction } from "@/app/organizador/entrar/actions";
import { hashRateLimitKey, RATE_LIMIT_MESSAGE, RATE_LIMITS } from "@/lib/security/rate-limit";

const LOGIN_FAILED = "Não foi possível entrar";
const EMAIL = "fulana@exemplo.com";
const PASSWORD = "senha-certa-123";
const EVENT_NEXT = "/organizador/eventos/f8009516-1f28-4cc9-a5d8-91121fca9dab";
const VERIFY_PATH = "/organizador/verificar";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function loginForm(overrides: Record<string, string> = {}): FormData {
  return form({ email: EMAIL, password: PASSWORD, ...overrides });
}

function rateLimitRpc({ ip = true, email = true }: { ip?: boolean; email?: boolean } = {}) {
  mocks.rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn !== "consume_rate_limit") return { data: null, error: { message: "inesperado" } };
    const bucket = String(args?.p_bucket ?? "");
    if (bucket === RATE_LIMITS.organizerLoginPerIp.bucket) return { data: ip, error: null };
    if (bucket === RATE_LIMITS.organizerLoginPerEmail.bucket) return { data: email, error: null };
    return { data: null, error: { message: "bucket inesperado" } };
  });
}

async function redirectOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    return (await promise) as string | undefined;
  } catch (error) {
    const match = /^NEXT_REDIRECT:(.+)$/.exec((error as Error).message);
    if (!match) throw error;
    return match[1];
  }
}

function rpcCalls(bucket: string) {
  return mocks.rpc.mock.calls.filter(
    ([fn, args]) => fn === "consume_rate_limit" && (args as { p_bucket?: string }).p_bucket === bucket,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers = new Headers({ "x-real-ip": "203.0.113.40" });
  rateLimitRpc();
  mocks.signInWithPassword.mockResolvedValue({ data: {}, error: null });
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.startLoginVerification.mockResolvedValue({ next: VERIFY_PATH });
});

describe("limites do login do organizador", () => {
  it("são 8 tentativas por e-mail e 25 por IP, em 15 minutos", () => {
    expect(RATE_LIMITS.organizerLoginPerEmail).toEqual({
      bucket: "org-login:email",
      limit: 8,
      windowSeconds: 900,
    });
    expect(RATE_LIMITS.organizerLoginPerIp).toEqual({
      bucket: "org-login:ip",
      limit: 25,
      windowSeconds: 900,
    });
  });
});

describe("organizerPasswordLoginAction", () => {
  it("o arquivo use server não exporta constantes", () => {
    const source = readFileSync(path.resolve(__dirname, "../../src/app/organizador/entrar/actions.ts"), "utf8");
    expect(source.startsWith('"use server";')).toBe(true);
    expect(source).not.toMatch(/^export const /m);
  });

  it("senha errada → mensagem única, sem iniciar a verificação", async () => {
    mocks.signInWithPassword.mockResolvedValue({
      data: {},
      error: { message: "Invalid login credentials" },
    });
    expect(await organizerPasswordLoginAction(undefined, loginForm())).toBe(LOGIN_FAILED);
    expect(mocks.startLoginVerification).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("e-mail inválido → mesma mensagem, sem chamar o Auth", async () => {
    expect(await organizerPasswordLoginAction(undefined, loginForm({ email: "nao-e-email" }))).toBe(
      LOGIN_FAILED,
    );
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(rpcCalls(RATE_LIMITS.organizerLoginPerIp.bucket)).toHaveLength(1);
    expect(rpcCalls(RATE_LIMITS.organizerLoginPerEmail.bucket)).toHaveLength(0);
  });

  it("conta recusada na verificação → mesma mensagem e sai da sessão local", async () => {
    mocks.startLoginVerification.mockRejectedValue(new Error("Não foi possível entrar."));
    expect(await organizerPasswordLoginAction(undefined, loginForm())).toBe(LOGIN_FAILED);
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("senha certa → vai para a tela do código", async () => {
    expect(await redirectOf(organizerPasswordLoginAction(undefined, loginForm()))).toBe(VERIFY_PATH);
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: PASSWORD });
    expect(mocks.startLoginVerification).toHaveBeenCalledWith("organizador");
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("senha certa com next interno → leva o destino para a tela do código", async () => {
    expect(
      await redirectOf(organizerPasswordLoginAction(undefined, loginForm({ next: EVENT_NEXT }))),
    ).toBe(`${VERIFY_PATH}?next=${encodeURIComponent(EVENT_NEXT)}`);
  });

  it("next externo é ignorado", async () => {
    expect(
      await redirectOf(
        organizerPasswordLoginAction(undefined, loginForm({ next: "https://exemplo.com/phishing" })),
      ),
    ).toBe(VERIFY_PATH);
  });

  it("normaliza o e-mail antes do limite e do Auth", async () => {
    expect(
      await redirectOf(organizerPasswordLoginAction(undefined, loginForm({ email: "  Fulana@Exemplo.com " }))),
    ).toBe(VERIFY_PATH);
    const emailCall = rpcCalls(RATE_LIMITS.organizerLoginPerEmail.bucket)[0]?.[1] as {
      p_key_hash: string;
    };
    expect(emailCall.p_key_hash).toBe(hashRateLimitKey(EMAIL));
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(EMAIL);
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: PASSWORD });
  });

  it("limite por e-mail: avisa, não chama o Auth e não revela se o e-mail existe", async () => {
    rateLimitRpc({ email: false });
    expect(await organizerPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(
      await organizerPasswordLoginAction(undefined, loginForm({ email: "outra@exemplo.com" })),
    ).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(mocks.startLoginVerification).not.toHaveBeenCalled();
  });

  it("limite por IP: mesma mensagem, sem chamar o Auth nem o limite por e-mail", async () => {
    rateLimitRpc({ ip: false });
    expect(await organizerPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(rpcCalls(RATE_LIMITS.organizerLoginPerEmail.bucket)).toHaveLength(0);
  });

  it("consulta o limite antes do Auth, com hash do IP e do e-mail", async () => {
    await redirectOf(organizerPasswordLoginAction(undefined, loginForm()));
    expect(mocks.rpc.mock.calls.map((call) => call[0])).toEqual([
      "consume_rate_limit",
      "consume_rate_limit",
    ]);
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "consume_rate_limit", {
      p_bucket: "org-login:ip",
      p_key_hash: hashRateLimitKey("203.0.113.40"),
      p_limit: 25,
      p_window_seconds: 900,
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "consume_rate_limit", {
      p_bucket: "org-login:email",
      p_key_hash: hashRateLimitKey(EMAIL),
      p_limit: 8,
      p_window_seconds: 900,
    });
    const dumped = JSON.stringify(mocks.rpc.mock.calls);
    expect(dumped).not.toContain("203.0.113.40");
    expect(dumped).not.toContain(EMAIL);
  });

  it("falha do limite conta como bloqueio, sem chamar o Auth", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "fora do ar" } });
    expect(await organizerPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });
});
