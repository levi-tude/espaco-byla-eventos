"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState, useTransition } from "react";

import { addManualEntry } from "@/app/equipe/eventos/[id]/relatorio/actions";
import { FinanceDialog } from "@/components/equipe/FinanceDialog";
import { Button } from "@/components/ui/Button";
import { Field, TextAreaField, controlClasses, labelClasses } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { formatMoney } from "@/lib/domain/service-fee";
import { parseReaisInput } from "@/lib/finance/fee-inputs";
import {
  MANUAL_ACCOUNT_MAX,
  MANUAL_DESCRIPTION_MAX,
  MANUAL_KIND_LABEL,
  MANUAL_KINDS,
  MANUAL_NOTE_MAX,
  normalizeManualInput,
  type ManualKind,
} from "@/lib/reports/manual-entries";

type SessionOption = { id: string; label: string };

export function ManualEntryButton({ eventId, sessions }: { eventId: string; sessions: SessionOption[] }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState("");

  return (
    <div className="no-print grid gap-2">
      <div>
        <Button onClick={() => setOpen(true)} variant="secondary">
          Lançar recebimento fora da plataforma
        </Button>
      </div>
      {done ? <Notice tone="success">{done}</Notice> : null}
      {open ? (
        <EntryDialog
          eventId={eventId}
          onClose={() => setOpen(false)}
          onDone={(message) => {
            setOpen(false);
            setDone(message);
          }}
          sessions={sessions}
        />
      ) : null}
    </div>
  );
}

function EntryDialog({
  eventId,
  sessions,
  onClose,
  onDone,
}: {
  eventId: string;
  sessions: SessionOption[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const selectId = useId();
  const [kind, setKind] = useState<ManualKind>("meia_fora");
  const [sessionId, setSessionId] = useState("");
  const [description, setDescription] = useState("");
  const [amountText, setAmountText] = useState("");
  const [account, setAccount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  const cents = amountText.trim() ? parseReaisInput(amountText) : null;
  const parsed = normalizeManualInput({
    eventId,
    sessionId: sessionId || null,
    kind,
    description,
    amountCents: cents,
    account,
    note,
  });
  const amountValid = cents !== null && cents !== 0 && (kind === "correcao" || cents > 0);
  const ready = parsed.ok;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || isPending) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await addManualEntry({
          eventId,
          sessionId: sessionId || null,
          kind,
          description,
          amountCents: cents,
          account,
          note,
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        onDone("Recebimento lançado. Ele já aparece no relatório, separado do Mercado Pago.");
        router.refresh();
      } catch {
        setError("Não foi possível lançar o recebimento.");
      }
    });
  }

  return (
    <FinanceDialog
      busy={isPending}
      eyebrow="Relatório do evento"
      onClose={onClose}
      onSubmit={submit}
      title="Lançar recebimento fora da plataforma"
      titleId={`recebimento-fora-${eventId}`}
    >
      <p className="text-base">
        Para dinheiro que não passou pelo Mercado Pago. Ele não entra no repasse nem na taxa. O lançamento não pode
        ser apagado: se errar, lance uma correção.
      </p>

      <fieldset className="grid gap-2">
        <legend className={labelClasses}>Tipo</legend>
        {MANUAL_KINDS.map((option) => (
          <label className="flex min-h-11 items-start gap-3 text-base" key={option}>
            <input
              checked={kind === option}
              className="mt-1 h-5 w-5 accent-byla-action"
              disabled={isPending}
              name={`tipo-${eventId}`}
              onChange={() => setKind(option)}
              type="radio"
            />
            <span>{MANUAL_KIND_LABEL[option]}</span>
          </label>
        ))}
      </fieldset>

      <div className="grid gap-1.5">
        <label className={labelClasses} htmlFor={selectId}>
          Sessão
        </label>
        <select
          className={`${controlClasses} min-h-12`}
          disabled={isPending}
          id={selectId}
          onChange={(event) => setSessionId(event.target.value)}
          value={sessionId}
        >
          <option value="">Sessão não informada</option>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.label}
            </option>
          ))}
        </select>
      </div>

      <Field
        autoComplete="off"
        disabled={isPending}
        hint="Ex.: 1 meia vendida na porta. O organizador do evento também vê este texto: não use telefone nem CPF."
        label="Descrição"
        maxLength={MANUAL_DESCRIPTION_MAX}
        onChange={(event) => setDescription(event.target.value)}
        required
        value={description}
      />

      <Field
        autoComplete="off"
        disabled={isPending}
        error={amountText.trim() && !amountValid ? "Valor inválido. Ex.: 25,00" : undefined}
        hint={
          amountValid && cents !== null
            ? cents < 0
              ? `− ${formatMoney(Math.abs(cents))}`
              : formatMoney(cents)
            : kind === "correcao"
              ? "Em reais. Use sinal de menos para tirar valor. Ex.: -25,00"
              : "Em reais. Ex.: 25,00"
        }
        label="Valor (R$)"
        onChange={(event) => setAmountText(event.target.value)}
        required
        value={amountText}
      />

      <Field
        autoComplete="off"
        disabled={isPending}
        hint="Só o Admin vê este campo. Ex.: Pix da conta pessoal"
        label="Conta de destino"
        maxLength={MANUAL_ACCOUNT_MAX}
        onChange={(event) => setAccount(event.target.value)}
        required
        value={account}
      />

      <TextAreaField
        disabled={isPending}
        hint={kind === "correcao" ? "Obrigatória na correção (mínimo de 5 caracteres)." : "Opcional."}
        label={kind === "correcao" ? "Observação (obrigatória)" : "Observação"}
        maxLength={MANUAL_NOTE_MAX}
        onChange={(event) => setNote(event.target.value)}
        value={note}
      />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
        <Button disabled={isPending} onClick={onClose} variant="secondary">
          Voltar
        </Button>
        <Button disabled={!ready} loading={isPending} loadingLabel="Lançando..." type="submit">
          Lançar recebimento
        </Button>
      </div>
    </FinanceDialog>
  );
}
