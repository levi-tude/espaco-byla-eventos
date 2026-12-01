import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  resendOrganizerLoginCodeAction,
  signOutOrganizerAction,
  submitOrganizerLoginCodeAction,
} from "@/app/organizador/verificar/actions";
import { BrandMark } from "@/components/brand/BrandMark";
import { ThemeToggle } from "@/components/brand/ThemeToggle";
import { LoginCodeForm } from "@/components/equipe/LoginCodeForm";
import { AREAS } from "@/lib/auth/area";
import {
  DEVICE_REMEMBER_DAYS,
  LOGIN_CODE_RESEND_SECONDS,
  LOGIN_CODE_TTL_MINUTES,
  maskEmail,
  secondsUntil,
} from "@/lib/auth/login-code";
import { SEND_FAILED_MESSAGE, readLoginState } from "@/lib/auth/login-verification";
import { loginCodeNoticeFromSearch } from "@/lib/auth/login-verify-notice";
import { applyOrganizerLoginNext, safeOrganizerNext, withOrganizerNextQuery } from "@/lib/auth/safe-next";
import { createServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Confirmar acesso",
  robots: { index: false, follow: false },
};

export default async function OrganizerVerifyPage(props?: {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { login, home } = AREAS.organizador;
  const supabase = await createServerClient();
  const state = await readLoginState(supabase, "organizador");
  const query = (await props?.searchParams) ?? {};
  const rawNext = query.next;
  const next = safeOrganizerNext(Array.isArray(rawNext) ? rawNext[0] : rawNext);
  if (state.status === "fora") redirect(withOrganizerNextQuery(login, next));
  if (state.status === "verificado") redirect(applyOrganizerLoginNext(home, next));

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const initialNotice = loginCodeNoticeFromSearch(query, SEND_FAILED_MESSAGE);

  return (
    <main className="relative flex min-h-dvh flex-col bg-byla-bg">
      <div className="flex justify-end px-4 pt-3 sm:px-6 sm:pt-4">
        <ThemeToggle />
      </div>
      <div className="flex flex-1 items-start justify-center px-4 pb-12 pt-4 sm:items-center sm:pt-0">
        <section className="w-full max-w-sm rounded-2xl border border-byla-border bg-byla-surface p-6 shadow-xl shadow-black/20 sm:p-8 dark:shadow-black/40">
          <div className="flex items-center gap-3">
            <BrandMark size={40} />
            <p className="font-display text-xl tracking-wide text-foreground">
              ACDH Eventos
            </p>
          </div>
          <h1 className="mt-6 text-2xl font-semibold tracking-tight text-foreground">
            Confirme que é você
          </h1>

          <LoginCodeForm
            actions={{
              // Server actions precisam ir direto ao Client Component.
              // Uma função anônima aqui quebra a página no deploy.
              submit: submitOrganizerLoginCodeAction,
              resend: resendOrganizerLoginCodeAction,
              signOut: signOutOrganizerAction,
            }}
            codeMinutes={LOGIN_CODE_TTL_MINUTES}
            hasCode={secondsUntil(state.codeExpiresAt) > 0}
            homePath={home}
            initialNotice={initialNotice}
            maskedEmail={maskEmail(user?.email)}
            nextPath={next}
            rememberDays={DEVICE_REMEMBER_DAYS}
            resendCooldownSeconds={LOGIN_CODE_RESEND_SECONDS}
            resendInSeconds={secondsUntil(state.resendAt)}
          />
        </section>
      </div>
    </main>
  );
}
