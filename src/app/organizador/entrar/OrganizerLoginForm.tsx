"use client";

import { useActionState } from "react";
import Link from "next/link";

import { organizerPasswordLoginAction } from "@/app/organizador/entrar/actions";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import type { ActionResult } from "@/lib/action-result";
import { loginVerifyPathWithNotice } from "@/lib/auth/login-verify-notice";
import { applyOrganizerLoginNext } from "@/lib/auth/safe-next";
import { PASSWORD_RESET_PATH } from "@/lib/organizer/invite-token-format";

const LOGIN_FAILED = "Não foi possível entrar";

type LoginDeps = {
  signIn: (email: string, password: string) => Promise<{ error: unknown }>;
  start: () => Promise<ActionResult<{ next: string; notice?: string }>>;
  signOut: () => Promise<unknown>;
};

/**
 * Senha errada, conta da equipe ou de outro tipo dão a mesma mensagem: a tela não
 * revela se o e-mail existe nem de que tipo é a conta.
 */
export async function signInOrganizer(
  input: { email: string; password: string; next?: string | null },
  deps: LoginDeps,
): Promise<{ ok: true; next: string } | { ok: false; error: string }> {
  const { error } = await deps.signIn(input.email, input.password);
  if (error) return { ok: false, error: LOGIN_FAILED };

  // Aparelho lembrado entra direto; senão o servidor manda o código por e-mail.
  const result = await deps.start().catch(() => null);
  if (!result?.ok) {
    await deps.signOut().catch(() => undefined);
    return { ok: false, error: LOGIN_FAILED };
  }
  return {
    ok: true,
    next: loginVerifyPathWithNotice(
      applyOrganizerLoginNext(result.data.next, input.next),
      result.data.notice,
    ),
  };
}

export function OrganizerLoginForm({ next }: { next?: string | null }) {
  const [error, action, isSubmitting] = useActionState(organizerPasswordLoginAction, undefined);

  return (
    <form action={action} className="mt-6 space-y-5">
      {next ? <input name="next" type="hidden" value={next} /> : null}
      <Field
        autoCapitalize="none"
        autoComplete="username"
        id="email"
        inputMode="email"
        label="E-mail"
        name="email"
        required
        spellCheck={false}
        type="email"
      />
      <Field
        autoComplete="current-password"
        id="password"
        label="Senha"
        name="password"
        required
        type="password"
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <Button fullWidth loading={isSubmitting} loadingLabel="Entrando..." size="lg" type="submit">
        Entrar
      </Button>

      <p className="text-center">
        <Link
          className="inline-flex min-h-11 items-center justify-center text-base font-medium text-byla-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-byla-blue"
          href={PASSWORD_RESET_PATH}
        >
          Esqueci minha senha
        </Link>
      </p>
    </form>
  );
}
