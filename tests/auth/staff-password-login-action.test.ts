import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
  startLoginVerification: vi.fn(),
  rpc: vi.fn(),
  headers: new Headers({ "x-real-ip": "203.0.113.41" }),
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

import { staffPasswordLoginAction } from "@/app/equipe/login/actions";
import { hashRateLimitKey, RATE_LIMIT_MESSAGE, RATE_LIMITS } from "@/lib/security/rate-limit";

const LOGIN_FAILED = "Não foi possível entrar";
const EMAIL = "secretaria@exemplo.com";
const PASSWORD = "senha-certa-123";
const VERIFY_PATH = "/equipe/verificar";
const ROOT = path.resolve(__dirname, "../..");

function loginForm(overrides: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({ email: EMAIL, password: PASSWORD, ...overrides })) {
    data.set(name, value);
  }
  return data;
}

function rateLimitRpc({ ip = true, email = true }: { ip?: boolean; email?: boolean } = {}) {
  mocks.rpc.mockImplementation(async (fn: string, args?: Record<string, unknown>) => {
    if (fn !== "consume_rate_limit") return { data: null, error: { message: "inesperado" } };
    const bucket = String(args?.p_bucket ?? "");
    if (bucket === RATE_LIMITS.staffLoginPerIp.bucket) return { data: ip, error: null };
    if (bucket === RATE_LIMITS.staffLoginPerEmail.bucket) return { data: email, error: null };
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers = new Headers({ "x-real-ip": "203.0.113.41" });
  rateLimitRpc();
  mocks.signInWithPassword.mockResolvedValue({ data: {}, error: null });
  mocks.signOut.mockResolvedValue({ error: null });
  mocks.startLoginVerification.mockResolvedValue({ next: VERIFY_PATH });
});

describe("login da equipe no servidor (auditoria)", () => {
  it("limites próprios: 8 por e-mail e 25 por IP em 15 minutos", () => {
    expect(RATE_LIMITS.staffLoginPerEmail).toEqual({ bucket: "staff-login:email", limit: 8, windowSeconds: 900 });
    expect(RATE_LIMITS.staffLoginPerIp).toEqual({ bucket: "staff-login:ip", limit: 25, windowSeconds: 900 });
  });

  it("o arquivo use server não exporta constantes", () => {
    const source = readFileSync(path.join(ROOT, "src/app/equipe/login/actions.ts"), "utf8");
    expect(source.startsWith('"use server";')).toBe(true);
    expect(source).not.toMatch(/^export const /m);
  });

  it("a tela não chama mais o Auth pelo navegador", () => {
    const page = readFileSync(path.join(ROOT, "src/app/equipe/login/page.tsx"), "utf8");
    const form = readFileSync(path.join(ROOT, "src/app/equipe/login/StaffLoginForm.tsx"), "utf8");
    for (const source of [page, form]) {
      expect(source).not.toContain("signInWithPassword");
      expect(source).not.toContain("@/lib/supabase/client");
    }
    expect(form).toContain("staffPasswordLoginAction");
  });

  it("senha certa → tela do código da equipe", async () => {
    expect(await redirectOf(staffPasswordLoginAction(undefined, loginForm()))).toBe(VERIFY_PATH);
    expect(mocks.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: PASSWORD });
    expect(mocks.startLoginVerification).toHaveBeenCalledWith("equipe");
  });

  it("aparelho lembrado → painel, com aviso repassado quando houver", async () => {
    mocks.startLoginVerification.mockResolvedValue({ next: "/equipe" });
    expect(await redirectOf(staffPasswordLoginAction(undefined, loginForm()))).toBe("/equipe");
  });

  it("senha errada → mensagem única, sem verificação", async () => {
    mocks.signInWithPassword.mockResolvedValue({ data: {}, error: { message: "Invalid login credentials" } });
    expect(await staffPasswordLoginAction(undefined, loginForm())).toBe(LOGIN_FAILED);
    expect(mocks.startLoginVerification).not.toHaveBeenCalled();
  });

  it("e-mail inválido → mesma mensagem, sem chamar o Auth", async () => {
    expect(await staffPasswordLoginAction(undefined, loginForm({ email: "nao-e-email" }))).toBe(LOGIN_FAILED);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it("falha na verificação → mesma mensagem e sai da sessão local", async () => {
    mocks.startLoginVerification.mockRejectedValue(new Error("Não foi possível entrar."));
    expect(await staffPasswordLoginAction(undefined, loginForm())).toBe(LOGIN_FAILED);
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("limite por IP: bloqueia antes do Auth e do limite por e-mail", async () => {
    rateLimitRpc({ ip: false });
    expect(await staffPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("limite por e-mail: bloqueia antes do Auth", async () => {
    rateLimitRpc({ email: false });
    expect(await staffPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it("usa hash do IP e do e-mail (nunca o valor cru)", async () => {
    await redirectOf(staffPasswordLoginAction(undefined, loginForm({ email: "  Secretaria@Exemplo.com " })));
    expect(mocks.rpc).toHaveBeenNthCalledWith(1, "consume_rate_limit", {
      p_bucket: "staff-login:ip",
      p_key_hash: hashRateLimitKey("203.0.113.41"),
      p_limit: 25,
      p_window_seconds: 900,
    });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, "consume_rate_limit", {
      p_bucket: "staff-login:email",
      p_key_hash: hashRateLimitKey(EMAIL),
      p_limit: 8,
      p_window_seconds: 900,
    });
    const dumped = JSON.stringify(mocks.rpc.mock.calls);
    expect(dumped).not.toContain("203.0.113.41");
    expect(dumped).not.toContain(EMAIL);
  });

  it("falha do limite conta como bloqueio (falha fechada)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "fora do ar" } });
    expect(await staffPasswordLoginAction(undefined, loginForm())).toBe(RATE_LIMIT_MESSAGE);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });
});
