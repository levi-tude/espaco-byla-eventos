"use server";

import { redirect } from "next/navigation";

import { startLoginVerification } from "@/lib/auth/login-verification";
import { loginVerifyPathWithNotice } from "@/lib/auth/login-verify-notice";
import { parseEmail } from "@/lib/organizer/validation";
import { clientIp, consumeRateLimit, RATE_LIMIT_MESSAGE, RATE_LIMITS } from "@/lib/security/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";

const LOGIN_FAILED = "Não foi possível entrar";

/**
 * Login com senha da equipe no servidor (igual ao do organizador): limite por IP do
 * visitante e por e-mail ANTES do Auth, mensagem única para qualquer falha e, depois da
 * senha certa, o código de 6 dígitos por e-mail (ou aparelho lembrado).
 */
export async function staffPasswordLoginAction(
  _prev: string | undefined,
  formData: FormData,
): Promise<string | undefined> {
  const password = String(formData.get("password") ?? "");
  const parsedEmail = parseEmail(formData.get("email"));

  const admin = createAdminClient();
  const ip = await clientIp();
  if (!(await consumeRateLimit(admin, RATE_LIMITS.staffLoginPerIp, ip))) {
    return RATE_LIMIT_MESSAGE;
  }
  if (parsedEmail.ok && !(await consumeRateLimit(admin, RATE_LIMITS.staffLoginPerEmail, parsedEmail.value))) {
    return RATE_LIMIT_MESSAGE;
  }
  if (!parsedEmail.ok || !password) return LOGIN_FAILED;

  const supabase = await createServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsedEmail.value,
    password,
  });
  if (error) return LOGIN_FAILED;

  try {
    const result = await startLoginVerification("equipe");
    redirect(loginVerifyPathWithNotice(result.next, result.notice));
  } catch (error) {
    // redirect() lança; qualquer outra falha encerra só esta sessão do navegador.
    if (isNextRedirect(error)) throw error;
    await supabase.auth.signOut({ scope: "local" });
    return LOGIN_FAILED;
  }
}

function isNextRedirect(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}
