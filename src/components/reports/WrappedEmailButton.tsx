"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState, useTransition } from "react";

import { previewWrappedEmail, resendWrappedEmail, sendWrappedEmail } from "@/app/equipe/eventos/[id]/relatorio/actions";
import { FinanceDialog } from "@/components/equipe/FinanceDialog";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { WRAPPED_RESEND_CONFIRM } from "@/lib/reports/wrapped-messages";

type Status = {
  ended: boolean;
  adminSentAt: string | null;
  organizerSentAt: string | null;
};

type Letter = { role: "admin" | "organizador"; toMasked: string; subject: string; text: string; html: string };

const ROLE_LABEL = { admin: "Admin (você)", organizador: "Organizador" } as const;

export function WrappedLetterPreview({ letter }: { letter: Letter }) {
  return (
    <section className="rounded-xl border border-byla-border p-3">
      <h3 className="text-sm font-semibold">{ROLE_LABEL[letter.role]}</h3>
      <p className="mt-1 text-sm text-byla-muted">Para {letter.toMasked}</p>
      <p className="mt-2 text-sm font-medium">{letter.subject}</p>
      <iframe
        className="mt-3 h-80 w-full rounded-lg border border-byla-border bg-white"
        sandbox=""
        srcDoc={letter.html}
        title={`Pré-visualização para ${ROLE_LABEL[letter.role]}`}
      />
    </section>
  );
}

export function WrappedEmailButton({ eventId, status }: { eventId: string; status: Status }) {
  const [open, setOpen] = useState(false);
  const [resendOpen, setResendOpen] = useState(false);
  const [done, setDone] = useState("");

  const sentAll = Boolean(status.adminSentAt && status.organizerSentAt);
  const sentSome = Boolean(status.adminSentAt || status.organizerSentAt);

  return (
    <div className="no-print grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setOpen(true)} variant="secondary">
          {sentAll ? "Ver envio da retrospectiva" : "Enviar retrospectiva por e-mail"}
        </Button>
        {sentSome ? (
          <Button onClick={() => setResendOpen(true)} variant="secondary">
            Reenviar retrospectiva
          </Button>
        ) : null}
      </div>
      {done ? <Notice tone="success">{done}</Notice> : null}
      {sentSome && !done ? (
        <p className="text-sm text-byla-muted">
          {status.adminSentAt ? "O seu e-mail já foi enviado. " : "O seu e-mail ainda não saiu. "}
          {status.organizerSentAt ? "O e-mail do organizador já foi enviado." : "O e-mail do organizador ainda não saiu."}
        </p>
      ) : null}
      {open ? (
        <WrappedDialog
          eventId={eventId}
          ended={status.ended}
          alreadySent={sentAll}
          onClose={() => setOpen(false)}
          onDone={(message) => {
            setOpen(false);
            setDone(message);
          }}
        />
      ) : null}
      {resendOpen ? (
        <ResendDialog
          eventId={eventId}
          onClose={() => setResendOpen(false)}
          onDone={(message) => {
            setResendOpen(false);
            setDone(message);
          }}
        />
      ) : null}
    </div>
  );
}

function WrappedDialog({
  eventId,
  ended,
  alreadySent,
  onClose,
  onDone,
}: {
  eventId: string;
  ended: boolean;
  alreadySent: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const titleId = useId();
  const [letters, setLetters] = useState<Letter[] | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function loadPreview() {
    setError("");
    startTransition(async () => {
      const result = await previewWrappedEmail(eventId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setLetters(result.data.letters);
      setWarning(result.data.warning);
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (alreadySent || !ended) return;
    setError("");
    startTransition(async () => {
      const result = await sendWrappedEmail(eventId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onDone(result.data.message);
      router.refresh();
    });
  }

  return (
    <FinanceDialog
      busy={isPending}
      eyebrow="Retrospectiva"
      onClose={onClose}
      onSubmit={onSubmit}
      title="Enviar a retrospectiva por e-mail"
      titleId={titleId}
    >
      <p className="text-sm text-byla-muted">
        Só você e o organizador dono deste evento recebem. O e-mail traz os números principais e um botão
        que abre a retrospectiva no site, com login. Não leva nome de cliente nem conta Pix.
      </p>
      {!ended ? <Notice tone="warning">Só depois que todas as sessões terminam.</Notice> : null}
      {alreadySent ? <Notice tone="success">A retrospectiva deste evento já foi enviada.</Notice> : null}
      {warning ? <Notice tone="warning">{warning}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {letters ? (
        <div className="grid gap-4">
          {letters.map((letter) => (
            <WrappedLetterPreview key={letter.role} letter={letter} />
          ))}
        </div>
      ) : (
        <Button
          disabled={isPending}
          onClick={loadPreview}
          type="button"
          variant="secondary"
        >
          {isPending ? "Montando o e-mail…" : "Ver o e-mail"}
        </Button>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={isPending} onClick={onClose} type="button" variant="secondary">
          Fechar
        </Button>
        {ended && !alreadySent ? (
          <Button disabled={isPending} type="submit">
            {isPending ? "Enviando…" : "Enviar agora"}
          </Button>
        ) : null}
      </div>
    </FinanceDialog>
  );
}

function ResendDialog({
  eventId,
  onClose,
  onDone,
}: {
  eventId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const titleId = useId();
  const [nonce] = useState(() => crypto.randomUUID());
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (data.get("confirm") !== "on") {
      setError(WRAPPED_RESEND_CONFIRM);
      return;
    }
    setError("");
    const extras = String(data.get("extras") ?? "");
    startTransition(async () => {
      const result = await resendWrappedEmail(eventId, extras, true, nonce);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onDone(result.data.message);
      router.refresh();
    });
  }

  return (
    <FinanceDialog
      busy={isPending}
      eyebrow="Reenvio"
      onClose={onClose}
      onSubmit={onSubmit}
      title="Reenviar a retrospectiva"
      titleId={titleId}
    >
      <p className="text-sm text-byla-muted">
        Isso envia de novo para você e para o organizador. Não é automático. Quem você adicionar abaixo recebe só o
        resumo do organizador, sem taxa e sem tarifa.
      </p>
      <label className="grid gap-1 text-sm font-medium" htmlFor={`${titleId}-extras`}>
        E-mails extras (opcional)
        <textarea
          className="min-h-20 rounded-xl border border-byla-border bg-transparent px-3 py-2 font-normal"
          id={`${titleId}-extras`}
          name="extras"
          placeholder="Um e-mail por linha, até 5"
        />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input className="mt-1" name="confirm" type="checkbox" />
        Confirmo o reenvio deste e-mail.
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button disabled={isPending} onClick={onClose} type="button" variant="secondary">
          Fechar
        </Button>
        <Button disabled={isPending} type="submit">
          {isPending ? "Reenviando…" : "Reenviar agora"}
        </Button>
      </div>
    </FinanceDialog>
  );
}
