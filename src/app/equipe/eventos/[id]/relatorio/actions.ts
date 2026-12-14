"use server";

import { revalidatePath } from "next/cache";

import { ActionError, type ActionResult, runAction } from "@/lib/action-result";
import { FINANCE_ADMIN_MESSAGE, FINANCE_DEVELOPER_MESSAGE, requireFinanceAdmin } from "@/lib/auth/finance-admin";
import { isUuid } from "@/lib/domain/ticket-types";
import { normalizeManualInput } from "@/lib/reports/manual-entries";
import {
  WRAPPED_ALREADY_SENT,
  WRAPPED_FAILED,
  WRAPPED_IN_PROGRESS,
  WRAPPED_INVALID_EVENT,
  WRAPPED_NOT_CONFIGURED,
  WRAPPED_NOT_ENDED,
  WRAPPED_OFF_PLATFORM,
  WRAPPED_PARTIAL,
  WRAPPED_PREVIEW_FALLBACK,
  WRAPPED_RESEND_CONFIRM,
  WRAPPED_RESEND_FALLBACK,
  WRAPPED_RESEND_NOT_SENT,
  WRAPPED_RESEND_OK,
  WRAPPED_RESEND_OK_EXTRAS,
  WRAPPED_RESEND_PARTIAL,
  WRAPPED_RESEND_TOO_SOON,
  WRAPPED_SEND_FALLBACK,
  WRAPPED_SENT_BOTH,
  WRAPPED_SENT_REMAINING,
} from "@/lib/reports/wrapped-messages";
import { previewEventWrapped, resendEventWrapped, sendEventWrapped } from "@/lib/reports/wrapped-process";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";

/** Recusa conhecida do banco vira mensagem para a tela; o resto fica genérico (e no log só o código). */
function refusal(error: { message: string; code?: string }): never {
  const dados = /^MANUAL_DADOS:\s*(.+)$/m.exec(error.message);
  if (dados?.[1]) throw new ActionError(dados[1].trim());
  if (error.message.includes("TAXA_DEV")) throw new ActionError(FINANCE_DEVELOPER_MESSAGE);
  if (error.message.includes("TAXA_ADMIN")) throw new ActionError(FINANCE_ADMIN_MESSAGE);
  if (error.message.includes("RELATORIO_ACESSO")) throw new ActionError("Acesso não autorizado.");
  console.error("[relatorio] Falha ao lançar o recebimento fora da plataforma.", error.code ?? "sem-codigo");
  throw new Error("record_event_manual_entry falhou");
}

/**
 * Lança um recebimento fora da plataforma (só Admin; o desenvolvedor só lê). Roda com a sessão de
 * quem está logado: a função do banco confere Admin, o código do e-mail e o evento. O lançamento
 * não pode ser alterado nem apagado; correção é um novo lançamento.
 */
export async function addManualEntry(input: unknown): Promise<ActionResult> {
  return runAction(async () => {
    const { userId } = await requireFinanceAdmin({ write: true });
    const parsed = normalizeManualInput(input);
    if (!parsed.ok) throw new ActionError(parsed.error);
    const value = parsed.value;

    const supabase = await createServerClient();
    const { error } = await supabase.rpc("record_event_manual_entry", {
      p_actor: userId,
      p_event_id: value.eventId,
      p_session_id: value.sessionId,
      p_kind: value.kind,
      p_description: value.description,
      p_amount_cents: value.amountCents,
      p_account: value.account,
      p_note: value.note,
    });
    if (error) refusal(error);

    revalidatePath(`/equipe/eventos/${value.eventId}/relatorio`);
    revalidatePath(`/organizador/eventos/${value.eventId}/relatorio`);
    return undefined;
  }, "Não foi possível lançar o recebimento.");
}


export type WrappedPreviewData = {
  ended: boolean;
  warning: string | null;
  letters: { role: "admin" | "organizador"; toMasked: string; subject: string; text: string; html: string }[];
};

export type WrappedSendData = { sent: number; failed: number; skipped: number; message: string };

/**
 * Mostra o texto da retrospectiva que iria para o Admin e para o organizador.
 * Não envia e não registra nada. Admin e a conta do desenvolvedor podem ver.
 */
export async function previewWrappedEmail(eventId: unknown): Promise<ActionResult<WrappedPreviewData>> {
  return runAction(async () => {
    await requireFinanceAdmin({ write: false });
    if (!isUuid(eventId)) throw new ActionError(WRAPPED_INVALID_EVENT);
    const result = await previewEventWrapped(createAdminClient(), eventId);
    if ("status" in result) {
      if (result.status === "not_configured") throw new ActionError(WRAPPED_NOT_CONFIGURED);
      if (result.status === "off_platform") throw new ActionError(WRAPPED_OFF_PLATFORM);
      throw new ActionError(WRAPPED_INVALID_EVENT);
    }
    return {
      ended: result.payload.ended,
      warning: result.warning,
      letters: result.letters,
    };
  }, WRAPPED_PREVIEW_FALLBACK);
}

/**
 * Envia a retrospectiva do evento (Admin + organizador dono). Idempotente:
 * o que já foi enviado não se repete. Admin e a conta do desenvolvedor podem enviar.
 */
export async function sendWrappedEmail(eventId: unknown): Promise<ActionResult<WrappedSendData>> {
  return runAction(async () => {
    await requireFinanceAdmin({ write: false });
    if (!isUuid(eventId)) throw new ActionError(WRAPPED_INVALID_EVENT);
    const result = await sendEventWrapped(createAdminClient(), eventId, "manual");
    if (result.status === "not_configured") throw new ActionError(WRAPPED_NOT_CONFIGURED);
    if (result.status === "not_found") throw new ActionError(WRAPPED_INVALID_EVENT);
    if (result.status === "off_platform") throw new ActionError(WRAPPED_OFF_PLATFORM);
    if (result.status === "not_ended") throw new ActionError(WRAPPED_NOT_ENDED);
    if (result.status === "already_sent") throw new ActionError(WRAPPED_ALREADY_SENT);
    if (result.status === "in_progress") throw new ActionError(WRAPPED_IN_PROGRESS);
    if (result.sent === 0 && result.failed > 0) throw new ActionError(WRAPPED_FAILED);
    const message =
      result.failed > 0
        ? WRAPPED_PARTIAL
        : result.sent === 2
          ? WRAPPED_SENT_BOTH
          : result.sent === 1
            ? WRAPPED_SENT_REMAINING
            : WRAPPED_ALREADY_SENT;
    revalidatePath(`/equipe/eventos/${eventId}/relatorio`);
    return { sent: result.sent, failed: result.failed, skipped: result.skipped, message };
  }, WRAPPED_SEND_FALLBACK);
}

/**
 * Reenvia a retrospectiva já enviada. Só Admin e a conta do desenvolvedor.
 * Não entra no envio automático. E-mails extras recebem o resumo do organizador.
 */
export async function resendWrappedEmail(
  eventId: unknown,
  extras: unknown,
  confirmed: unknown,
  nonce: unknown,
): Promise<ActionResult<WrappedSendData>> {
  return runAction(async () => {
    const access = await requireFinanceAdmin({ write: false });
    if (confirmed !== true || typeof nonce !== "string" || !isUuid(nonce)) throw new ActionError(WRAPPED_RESEND_CONFIRM);
    if (!isUuid(eventId)) throw new ActionError(WRAPPED_INVALID_EVENT);
    const result = await resendEventWrapped(createAdminClient(), eventId, extras, access.userId, {
      confirmed,
      nonce,
    });
    if (result.status === "not_configured") throw new ActionError(WRAPPED_NOT_CONFIGURED);
    if (result.status === "not_found") throw new ActionError(WRAPPED_INVALID_EVENT);
    if (result.status === "off_platform") throw new ActionError(WRAPPED_OFF_PLATFORM);
    if (result.status === "not_ended") throw new ActionError(WRAPPED_NOT_ENDED);
    if (result.status === "invalid_extras") throw new ActionError(result.error);
    if (result.status === "not_confirmed") throw new ActionError(WRAPPED_RESEND_CONFIRM);
    if (result.status === "not_sent") throw new ActionError(WRAPPED_RESEND_NOT_SENT);
    if (result.status === "too_soon") throw new ActionError(WRAPPED_RESEND_TOO_SOON);
    if (result.sent === 0 && result.failed > 0) throw new ActionError(WRAPPED_FAILED);
    const message =
      result.failed > 0 ? WRAPPED_RESEND_PARTIAL : result.extra > 0 ? WRAPPED_RESEND_OK_EXTRAS : WRAPPED_RESEND_OK;
    revalidatePath(`/equipe/eventos/${eventId}/relatorio`);
    return { sent: result.sent, failed: result.failed, skipped: 0, message };
  }, WRAPPED_RESEND_FALLBACK);
}
