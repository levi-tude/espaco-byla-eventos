"use client";

import { useActionState } from "react";
import Link from "next/link";

import { organizerPasswordLoginAction } from "@/app/organizador/entrar/actions";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { PASSWORD_RESET_PATH } from "@/lib/organizer/invite-token-format";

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
