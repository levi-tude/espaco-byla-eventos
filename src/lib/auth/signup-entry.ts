import "server-only";

import { cookies, headers } from "next/headers";

import { ActionError } from "@/lib/action-result";
import { AREAS } from "@/lib/auth/area";
import { DEVICE_REMEMBER_DAYS, deviceLabel, newDeviceToken } from "@/lib/auth/login-code";
import { startLoginVerification } from "@/lib/auth/login-verification";
import { sessionIdFromAccessToken } from "@/lib/auth/session-claims";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";

export type SignupEntryInput = {
  tokenHash: string;
  userId: string;
  email: string;
  password: string;
  remember: boolean;
  destination: string;
};

/**
 * Logo depois de aceitar o convite: entra com a senha nova NO SERVIDOR e pede ao banco a
 * verificação única do cadastro (verify_signup_session: hash do convite + sessão recém-aberta,
 * até 10 minutos depois do aceite, uma vez só). O e-mail acabou de ser confirmado com o
 * código do convite, então não manda um segundo código.
 *
 * Se o banco recusar, cai no fluxo normal (código no e-mail e tela de verificação). Se nem
 * isso der, encerra a sessão deste navegador e devolve null (a tela mostra "Entrar").
 * Nunca lança: a conta já existe.
 */
export async function enterOrganizerAreaAfterSignup(input: SignupEntryInput): Promise<string | null> {
  let supabase: Awaited<ReturnType<typeof createServerClient>> | null = null;
  try {
    supabase = await createServerClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });
    if (error || data.user?.id !== input.userId) {
      if (!error) await supabase.auth.signOut({ scope: "local" });
      console.error("[convite] Entrada depois do cadastro não aconteceu (login).");
      return null;
    }

    const sessionId = sessionIdFromAccessToken(data.session?.access_token);
    const deviceToken = input.remember ? newDeviceToken() : null;
    const label = deviceToken ? deviceLabel((await headers()).get("user-agent")) : null;
    const { data: status, error: rpcError } = sessionId
      ? await createAdminClient().rpc("verify_signup_session", {
          p_token_hash: input.tokenHash,
          p_user_id: input.userId,
          p_session_id: sessionId,
          p_device_token: deviceToken,
          p_device_label: label,
        })
      : { data: null, error: null };

    if (!rpcError && status === "ok") {
      if (deviceToken) {
        const { deviceCookie, cookiePath } = AREAS.organizador;
        (await cookies()).set(deviceCookie, deviceToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: cookiePath,
          maxAge: DEVICE_REMEMBER_DAYS * 24 * 60 * 60,
        });
      }
      return input.destination;
    }

    console.error(
      "[convite] Verificação do cadastro recusada; seguindo com o código.",
      rpcError?.code ?? (sessionId ? String(status) : "sem-sessao"),
    );
    try {
      const result = await startLoginVerification("organizador");
      return result.next;
    } catch (fallbackError) {
      if (!(fallbackError instanceof ActionError)) throw fallbackError;
      await supabase.auth.signOut({ scope: "local" });
      return null;
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "desconhecido";
    console.error("[convite] Falha ao entrar depois do cadastro.", { name });
    await supabase?.auth.signOut({ scope: "local" }).catch(() => undefined);
    return null;
  }
}
