"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import {
  cancelPixChange,
  sendPixChangeCode,
  sendPixSetupCode,
  submitFirstPix,
  submitPixChange,
} from "@/app/organizador/conta/actions";
import { FinanceDialog } from "@/components/equipe/FinanceDialog";
import { PixKeyFields } from "@/components/organizer/PixKeyFields";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { pixKeyIsDocument } from "@/lib/organizer/pix-key";

type PixDialogMode = "troca" | "cadastro";

/** Botão "Trocar chave PIX": 1) código no e-mail; 2) código + chave nova. */
export function PixChangeButton() {
  return <PixDialogButton label="Trocar chave PIX" mode="troca" variant="secondary" />;
}

/** Conta criada sem PIX: "Cadastrar chave PIX" (código no e-mail e gravação na hora). */
export function PixSetupButton() {
  return <PixDialogButton label="Cadastrar chave PIX" mode="cadastro" variant="primary" />;
}

function PixDialogButton({
  label,
  mode,
  variant,
}: {
  label: string;
  mode: PixDialogMode;
  variant: "primary" | "secondary";
}) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState("");

  return (
    <div className="grid gap-2">
      {done && mode === "cadastro" ? null : (
        <Button onClick={() => setOpen(true)} variant={variant}>
          {label}
        </Button>
      )}
      {done ? <Notice tone="success">{done}</Notice> : null}
      {open ? (
        <PixChangeDialog
          mode={mode}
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

function PixChangeDialog({
  mode,
  onClose,
  onDone,
}: {
  mode: PixDialogMode;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const setup = mode === "cadastro";
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [pixKeyType, setPixKeyType] = useState("");
  const [pixKey, setPixKey] = useState("");
  const [holderName, setHolderName] = useState("");
  const [holderDocument, setHolderDocument] = useState("");
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function requestCode() {
    setError("");
    startTransition(async () => {
      try {
        const result = await (setup ? sendPixSetupCode() : sendPixChangeCode());
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setSentTo(result.data.email);
      } catch {
        setError("Não foi possível enviar o código. Tente de novo em instantes.");
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;
    if (!sentTo) {
      requestCode();
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        const input = {
          code,
          pixKeyType,
          pixKey: pixKeyIsDocument(pixKeyType) ? holderDocument : pixKey,
          pixHolderName: holderName,
          pixHolderDocument: holderDocument,
        };
        const result = setup ? await submitFirstPix(input) : await submitPixChange(input);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        onDone(
          setup
            ? "Chave PIX cadastrada. Agora você já pode enviar eventos e abrir as vendas."
            : "Troca pedida. A ACDH Eventos confere e confirma; até lá, os repasses ficam na chave atual.",
        );
        router.refresh();
      } catch {
        setError(setup ? "Não foi possível cadastrar a chave PIX. Tente de novo." : "Não foi possível pedir a troca. Tente de novo.");
      }
    });
  }

  return (
    <FinanceDialog
      busy={isPending}
      eyebrow="Recebimento"
      onClose={onClose}
      onSubmit={submit}
      title={setup ? "Cadastrar chave PIX" : "Trocar chave PIX"}
      titleId={setup ? "cadastrar-pix" : "trocar-pix"}
    >
      {!sentTo ? (
        <>
          <p className="text-base">
            {setup
              ? "Por segurança, enviamos um código para o e-mail da sua conta. Com o código, você cadastra a chave que vai receber os repasses."
              : "Por segurança, enviamos um código para o e-mail da sua conta. Depois, a ACDH Eventos confere a chave nova antes de usar nos repasses (pode levar até 1 dia)."}
          </p>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
            <Button disabled={isPending} onClick={onClose} variant="secondary">
              Voltar
            </Button>
            <Button loading={isPending} loadingLabel="Enviando..." type="submit">
              Enviar código para o meu e-mail
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-base">
            Enviamos um código para <strong>{sentTo}</strong>. Ele vale por 10 minutos.
          </p>
          <Field
            autoComplete="one-time-code"
            disabled={isPending}
            inputMode="numeric"
            label="Código"
            maxLength={7}
            onChange={(event) => setCode(event.target.value)}
            required
            value={code}
          />
          <Notice live={false} tone="warning">
            O repasse vai para esta chave. O titular precisa ser você ou a sua empresa. Confira com cuidado.
          </Notice>
          <PixKeyFields
            disabled={isPending}
            holderDocument={holderDocument}
            holderName={holderName}
            idPrefix={setup ? "primeira-pix" : "nova-pix"}
            onChange={(field, value) => {
              if (field === "pixKeyType") setPixKeyType(value);
              if (field === "pixKey") setPixKey(value);
              if (field === "pixHolderName") setHolderName(value);
              if (field === "pixHolderDocument") setHolderDocument(value);
            }}
            pixKey={pixKey}
            pixKeyType={pixKeyType}
          />
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="grid gap-2 sm:flex sm:flex-wrap sm:justify-end">
            <Button disabled={isPending} onClick={requestCode} variant="ghost">
              Enviar outro código
            </Button>
            <Button disabled={isPending} onClick={onClose} variant="secondary">
              Voltar
            </Button>
            <Button loading={isPending} loadingLabel="Enviando..." type="submit">
              {setup ? "Cadastrar chave" : "Pedir troca"}
            </Button>
          </div>
        </>
      )}
    </FinanceDialog>
  );
}

/** "Cancelar troca" enquanto o Espaço não decidiu. */
export function CancelPixChangeButton({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [isPending, startTransition] = useTransition();

  function cancel() {
    if (!window.confirm("Cancelar o pedido de troca da chave PIX?")) return;
    setError("");
    startTransition(async () => {
      try {
        const result = await cancelPixChange(requestId);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        router.refresh();
      } catch {
        setError("Não foi possível cancelar a troca. Tente de novo.");
      }
    });
  }

  return (
    <div className="grid gap-2">
      <Button loading={isPending} loadingLabel="Cancelando..." onClick={cancel} variant="secondary">
        Cancelar troca
      </Button>
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
