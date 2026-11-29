"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState, useTransition } from "react";

import { previewWrappedEmail, sendWrappedEmail } from "@/app/equipe/eventos/[id]/relatorio/actions";
import { FinanceDialog } from "@/components/equipe/FinanceDialog";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";

type Status = {
  ended: boolean;
  adminSentAt: string | null;
  organizerSentAt: string | null;
};

type Letter = { role: "admin" | "organizador"; toMasked: string; subject: string; text: string };

const ROLE_LABEL = { admin: "Admin (você)", organizador: "Organizador" } as const;

export function WrappedEmailButton({ eventId, status }: { eventId: string; status: Status }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState("");

  const sentAll = Boolean(status.adminSentAt && status.organizerSentAt);
  const sentSome = Boolean(status.adminSentAt || status.organizerSentAt);

  return (
    <div className="no-print grid gap-2">
      <div>
        <Button onClick={() => setOpen(true)} variant="secondary">
          {sentAll ? "Ver envio da retrospectiva" : "Enviar retrospectiva por e-mail"}
        </Button>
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
            <section className="rounded-xl border border-byla-border p-3" key={letter.role}>
              <h3 className="text-sm font-semibold">{ROLE_LABEL[letter.role]}</h3>
              <p className="mt-1 text-sm text-byla-muted">Para {letter.toMasked}</p>
              <p className="mt-2 text-sm font-medium">{letter.subject}</p>
              <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-foreground">{letter.text}</pre>
            </section>
          ))}
        </div>
      ) : (
        <Button
          disabled={isPending}
          onClick={loadPreview}
          type="button"
          variant="secondary"
        >
          {isPending ? "Montando o texto…" : "Ver o texto do e-mail"}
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
