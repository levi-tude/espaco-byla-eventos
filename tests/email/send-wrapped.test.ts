import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  DEFAULT_WRAPPED_ADMIN_EMAIL,
  wrappedAdminEmail,
  wrappedEmailConfig,
} from "@/lib/email/send-wrapped";

describe("endereço do Admin da retrospectiva", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sem WRAPPED_ADMIN_EMAIL usa o endereço padrão do Admin", () => {
    vi.stubEnv("WRAPPED_ADMIN_EMAIL", "");
    vi.stubEnv("ALERT_EMAIL", "alertas@example.com");
    expect(wrappedAdminEmail()).toBe(DEFAULT_WRAPPED_ADMIN_EMAIL);
    expect(DEFAULT_WRAPPED_ADMIN_EMAIL).toBe("levidavitudesilva@gmail.com");
  });

  it("WRAPPED_ADMIN_EMAIL válido tem prioridade sobre o padrão", () => {
    vi.stubEnv("WRAPPED_ADMIN_EMAIL", "outro@example.com");
    expect(wrappedAdminEmail()).toBe("outro@example.com");
  });

  it("endereço inválido no ambiente cai no padrão", () => {
    vi.stubEnv("WRAPPED_ADMIN_EMAIL", "nao-e-email");
    expect(wrappedAdminEmail()).toBe(DEFAULT_WRAPPED_ADMIN_EMAIL);
  });

  it("a config do envio leva esse endereço quando o serviço de e-mail está pronto", () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("RESEND_FROM_EMAIL", "ACDH Eventos <ingressos@example.com>");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://acdheventos.com.br/");
    vi.stubEnv("WRAPPED_ADMIN_EMAIL", "");
    expect(wrappedEmailConfig()).toMatchObject({
      appUrl: "https://acdheventos.com.br",
      adminEmail: DEFAULT_WRAPPED_ADMIN_EMAIL,
    });
  });
});
