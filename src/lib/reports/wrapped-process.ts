import "server-only";

import { maskEmail } from "@/lib/domain/mask";
import { isUuid } from "@/lib/domain/ticket-types";
import { buildWrappedEmail, type WrappedEmailContent } from "@/lib/email/wrapped-template";
import {
  sendWrappedEmail,
  wrappedEmailConfig,
  type WrappedEmailConfig,
} from "@/lib/email/send-wrapped";
import {
  parseDueWrappedList,
  parseWrappedPayload,
  parseWrappedStatus,
  type WrappedPayload,
  type WrappedRole,
  type WrappedStatus,
} from "@/lib/reports/wrapped";
import type { createAdminClient } from "@/lib/supabase/admin";

type AdminClient = ReturnType<typeof createAdminClient>;

export type WrappedPreviewLetter = {
  role: WrappedRole;
  toMasked: string;
  subject: string;
  text: string;
};

export type WrappedPreview = {
  payload: WrappedPayload;
  letters: WrappedPreviewLetter[];
  warning: string | null;
};

export type WrappedSendOutcome =
  | { status: "not_configured" }
  | { status: "not_found" }
  | { status: "not_ended" }
  | { status: "already_sent" }
  | { status: "in_progress" }
  | { status: "ok"; sent: number; failed: number; skipped: number };

export type WrappedCronResult =
  | { status: "not_configured" }
  | { status: "error" }
  | { status: "ok"; events: number; sent: number; failed: number; skipped: number };

export type WrappedProcessDeps = {
  config?: WrappedEmailConfig | null;
  send?: typeof sendWrappedEmail;
  organizerEmail?: (admin: AdminClient, userId: string) => Promise<string | null>;
};

async function defaultOrganizerEmail(admin: AdminClient, userId: string): Promise<string | null> {
  if (!isUuid(userId)) return null;
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    const email = data?.user?.email ?? null;
    if (error || !email) {
      console.warn("[retrospectiva] Organizador sem e-mail; envio do dono pulado.");
      return null;
    }
    return email;
  } catch {
    console.error("[retrospectiva] Falha ao ler o e-mail do organizador.");
    return null;
  }
}

async function loadPayload(admin: AdminClient, eventId: string): Promise<WrappedPayload | null> {
  const { data, error } = await admin.rpc("event_wrapped_payload", { p_event_id: eventId });
  if (error) {
    console.error("[retrospectiva] Falha ao ler os números do evento.", error.code);
    return null;
  }
  return parseWrappedPayload(data);
}

export async function loadWrappedStatus(admin: AdminClient, eventId: string): Promise<WrappedStatus | null> {
  if (!isUuid(eventId)) return null;
  const { data, error } = await admin.rpc("event_wrapped_status", { p_event_id: eventId });
  if (error) {
    console.error("[retrospectiva] Falha ao ler o status do envio.", error.code);
    return null;
  }
  return parseWrappedStatus(data);
}

type Recipient = { role: WrappedRole; to: string; userId: string | null };

async function resolveRecipients(
  admin: AdminClient,
  payload: WrappedPayload,
  config: WrappedEmailConfig,
  organizerEmail: NonNullable<WrappedProcessDeps["organizerEmail"]>,
): Promise<{ recipients: Recipient[]; warning: string | null }> {
  const recipients: Recipient[] = [];
  let warning: string | null = null;
  if (config.adminEmail) {
    recipients.push({ role: "admin", to: config.adminEmail, userId: null });
  } else {
    warning = "Falta um endereço válido do Admin (WRAPPED_ADMIN_EMAIL). O e-mail do Admin não entra nesta rodada.";
    console.warn("[retrospectiva] Endereço do Admin inválido; envio do Admin pulado.");
  }
  if (payload.organizerId) {
    const to = await organizerEmail(admin, payload.organizerId);
    if (to) recipients.push({ role: "organizador", to, userId: payload.organizerId });
    else warning = warning ?? "O organizador não tem e-mail cadastrado. Só o Admin recebe nesta rodada.";
  }
  return { recipients, warning };
}

export async function previewEventWrapped(
  admin: AdminClient,
  eventId: string,
  deps: WrappedProcessDeps = {},
): Promise<WrappedPreview | { status: "not_configured" | "not_found" }> {
  if (!isUuid(eventId)) return { status: "not_found" };
  const config = deps.config === undefined ? wrappedEmailConfig() : deps.config;
  if (!config) return { status: "not_configured" };
  const payload = await loadPayload(admin, eventId);
  if (!payload) return { status: "not_found" };
  const organizerEmail = deps.organizerEmail ?? defaultOrganizerEmail;
  const { recipients, warning } = await resolveRecipients(admin, payload, config, organizerEmail);
  const letters = recipients.map((recipient) => {
    const content: WrappedEmailContent = buildWrappedEmail(recipient.role, payload, config.appUrl);
    return {
      role: recipient.role,
      toMasked: maskEmail(recipient.to),
      subject: content.subject,
      text: content.text,
    };
  });
  return { payload, letters, warning };
}

async function deliverOne(
  admin: AdminClient,
  eventId: string,
  recipient: Recipient,
  payload: WrappedPayload,
  config: WrappedEmailConfig,
  send: typeof sendWrappedEmail,
): Promise<"sent" | "failed" | "skipped"> {
  const { data: claim, error: claimError } = await admin.rpc("claim_event_wrapped_email", {
    p_event_id: eventId,
    p_recipient_role: recipient.role,
  });
  if (claimError) {
    console.error("[retrospectiva] Falha ao reivindicar o envio.", claimError.code);
    return "failed";
  }
  if (claim === "already_sent") return "skipped";
  if (claim === "in_progress" || claim === "invalid") {
    return claim === "in_progress" ? "skipped" : "failed";
  }

  const content = buildWrappedEmail(recipient.role, payload, config.appUrl);
  const result = await send({
    config,
    to: recipient.to,
    content,
    idempotencyKey: `retrospectiva/${eventId}/${recipient.role}`,
  });

  if (result === "sent") {
    const { error: markError } = await admin.rpc("mark_event_wrapped_email_sent", {
      p_event_id: eventId,
      p_recipient_role: recipient.role,
      p_recipient_user_id: recipient.userId,
    });
    if (markError) {
      console.error("[retrospectiva] E-mail enviado, mas o envio não foi registrado.", markError.code);
    }
    return "sent";
  }

  const { error: releaseError } = await admin.rpc("release_event_wrapped_email", {
    p_event_id: eventId,
    p_recipient_role: recipient.role,
  });
  if (releaseError) {
    console.error("[retrospectiva] Falha ao liberar o envio para nova tentativa.", releaseError.code);
  }
  return "failed";
}

export async function sendEventWrapped(
  admin: AdminClient,
  eventId: string,
  mode: "cron" | "manual",
  deps: WrappedProcessDeps = {},
): Promise<WrappedSendOutcome> {
  if (!isUuid(eventId)) return { status: "not_found" };
  const config = deps.config === undefined ? wrappedEmailConfig() : deps.config;
  if (!config) return { status: "not_configured" };
  const payload = await loadPayload(admin, eventId);
  if (!payload) return { status: "not_found" };
  if (mode === "cron" && !payload.due) return { status: "not_ended" };
  if (mode === "manual" && !payload.ended) return { status: "not_ended" };

  const organizerEmail = deps.organizerEmail ?? defaultOrganizerEmail;
  const { recipients } = await resolveRecipients(admin, payload, config, organizerEmail);
  if (recipients.length === 0) return { status: "not_configured" };

  const send = deps.send ?? sendWrappedEmail;
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const recipient of recipients) {
    const result = await deliverOne(admin, eventId, recipient, payload, config, send);
    if (result === "sent") sent += 1;
    else if (result === "failed") failed += 1;
    else skipped += 1;
  }

  if (sent === 0 && failed === 0 && skipped > 0) return { status: "already_sent" };
  if (sent === 0 && failed > 0 && skipped === 0) return { status: "ok", ...{ sent, failed, skipped } };
  return { status: "ok", sent, failed, skipped };
}

export async function runEventWrappedEmails(
  admin: AdminClient,
  deps: WrappedProcessDeps = {},
): Promise<WrappedCronResult> {
  const config = deps.config === undefined ? wrappedEmailConfig() : deps.config;
  if (!config) {
    console.error(
      "[retrospectiva] Envios não feitos: configure RESEND_API_KEY, RESEND_FROM_EMAIL e NEXT_PUBLIC_APP_URL.",
    );
    return { status: "not_configured" };
  }

  const { data, error } = await admin.rpc("list_due_event_wrapped");
  if (error) {
    console.error("[retrospectiva] Falha ao listar eventos para a retrospectiva.", error.code);
    return { status: "error" };
  }

  const events = parseDueWrappedList(data);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of events) {
    const result = await sendEventWrapped(admin, row.eventId, "cron", { ...deps, config });
    if (result.status === "ok") {
      sent += result.sent;
      failed += result.failed;
      skipped += result.skipped;
    } else if (result.status === "already_sent" || result.status === "in_progress") {
      skipped += 1;
    } else if (result.status === "not_configured" || result.status === "not_found" || result.status === "not_ended") {
      failed += 1;
    }
  }
  return { status: "ok", events: events.length, sent, failed, skipped };
}
