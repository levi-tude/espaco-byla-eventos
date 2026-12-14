import "server-only";

import { maskEmail } from "@/lib/domain/mask";
import { isUuid } from "@/lib/domain/ticket-types";
import { buildWrappedEmail, type WrappedEmailContent } from "@/lib/email/wrapped-template";
import { attachOffPlatform } from "@/lib/reports/close-dashboard";
import { summarizeSiteTickets } from "@/lib/reports/close-figures";
import { RATE_LIMITS, releaseRateLimit, tryConsumeRateLimit } from "@/lib/security/rate-limit";
import {
  sendWrappedEmail,
  wrappedEmailConfig,
  type WrappedEmailConfig,
} from "@/lib/email/send-wrapped";
import { extrasBeyond, parseExtraRecipients } from "@/lib/reports/wrapped-recipients";
import {
  parseDueWrappedList,
  parseOffPlatformRows,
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
  html: string;
};

export type WrappedPreview = {
  payload: WrappedPayload;
  letters: WrappedPreviewLetter[];
  warning: string | null;
};

export type WrappedSendOutcome =
  | { status: "not_configured" }
  | { status: "not_found" }
  | { status: "off_platform" }
  | { status: "not_ended" }
  | { status: "already_sent" }
  | { status: "in_progress" }
  | { status: "ok"; sent: number; failed: number; skipped: number };

export type WrappedResendOutcome =
  | { status: "not_configured" }
  | { status: "not_found" }
  | { status: "off_platform" }
  | { status: "not_ended" }
  | { status: "invalid_extras"; error: string }
  | { status: "not_confirmed" }
  | { status: "not_sent" }
  | { status: "too_soon" }
  | { status: "ok"; sent: number; failed: number; extra: number };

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

type PayloadLoad = { ok: true; payload: WrappedPayload } | { ok: false; status: "not_found" | "off_platform" };

async function loadPayload(admin: AdminClient, eventId: string): Promise<PayloadLoad> {
  const { data, error } = await admin.rpc("event_wrapped_payload", { p_event_id: eventId });
  if (error) {
    console.error("[retrospectiva] Falha ao ler os números do evento.", error.code);
    return { ok: false, status: "not_found" };
  }
  const parsed = parseWrappedPayload(data);
  if (!parsed) return { ok: false, status: "not_found" };

  const off = await admin.rpc("event_wrapped_off_platform", { p_event_id: eventId });
  if (off.error) {
    console.error("[retrospectiva] Falha ao ler o recebido fora da plataforma.", off.error.code);
    return { ok: false, status: "off_platform" };
  }
  const site = await loadSiteFigures(admin, eventId);
  if (!site) return { ok: false, status: "off_platform" };
  return {
    ok: true,
    payload: {
      ...attachOffPlatform(parsed, parseOffPlatformRows(off.data)),
      siteBonusTickets: site.bonusTickets,
      siteTypes: site.types,
      siteMethods: site.methods,
    },
  };
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null) : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function whole(value: unknown): number {
  const n = typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** Ingressos válidos do site: tipo, preço e forma de pagamento. Sem nome nem e-mail. */
async function loadSiteFigures(admin: AdminClient, eventId: string) {
  const tickets = await admin
    .from("tickets")
    .select("kind, price_cents, ticket_type_id, order_id")
    .eq("event_id", eventId)
    .in("status", ["pago", "check_in"]);
  if (tickets.error) {
    console.error("[retrospectiva] Falha ao ler os ingressos do site.", tickets.error.code);
    return null;
  }
  const rows = records(tickets.data);
  const typeIds = [...new Set(rows.flatMap((row) => { const id = text(row.ticket_type_id); return id ? [id] : []; }))];
  const orderIds = [...new Set(rows.flatMap((row) => { const id = text(row.order_id); return id ? [id] : []; }))];
  const types = typeIds.length === 0 ? { data: [], error: null } : await admin.from("ticket_types").select("id, name").in("id", typeIds);
  const orders = orderIds.length === 0 ? { data: [], error: null } : await admin.from("orders").select("id, payment_method").in("id", orderIds);
  if (types.error) {
    console.error("[retrospectiva] Falha ao ler os tipos de ingresso.", types.error.code);
    return null;
  }
  if (orders.error) {
    console.error("[retrospectiva] Falha ao ler a forma de pagamento.", orders.error.code);
    return null;
  }
  const typeName = new Map(records(types.data).map((row) => [text(row.id) ?? "", text(row.name) ?? ""]));
  const method = new Map(records(orders.data).map((row) => [text(row.id) ?? "", text(row.payment_method)]));
  return summarizeSiteTickets(
    rows.map((row) => ({
      kind: text(row.kind) ?? "",
      typeName: typeName.get(text(row.ticket_type_id) ?? "") ?? "",
      priceCents: whole(row.price_cents),
      paymentMethod: method.get(text(row.order_id) ?? "") ?? null,
    })),
  );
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
): Promise<WrappedPreview | { status: "not_configured" | "not_found" | "off_platform" }> {
  if (!isUuid(eventId)) return { status: "not_found" };
  const config = deps.config === undefined ? wrappedEmailConfig() : deps.config;
  if (!config) return { status: "not_configured" };
  const loaded = await loadPayload(admin, eventId);
  if (!loaded.ok) return { status: loaded.status };
  const payload = loaded.payload;
  const organizerEmail = deps.organizerEmail ?? defaultOrganizerEmail;
  const { recipients, warning } = await resolveRecipients(admin, payload, config, organizerEmail);
  const letters = recipients.map((recipient) => {
    const content: WrappedEmailContent = buildWrappedEmail(recipient.role, payload, config.appUrl);
    return {
      role: recipient.role,
      toMasked: maskEmail(recipient.to),
      subject: content.subject,
      text: content.text,
      html: content.html,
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
  const loaded = await loadPayload(admin, eventId);
  if (!loaded.ok) return { status: loaded.status };
  const payload = loaded.payload;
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
    } else if (
      result.status === "not_configured" ||
      result.status === "not_found" ||
      result.status === "not_ended" ||
      result.status === "off_platform"
    ) {
      failed += 1;
    }
  }
  return { status: "ok", events: events.length, sent, failed, skipped };
}

/**
 * Reenvio manual. Não mexe no envio automático: não apaga o registro e o cron
 * continua pulando o que já foi enviado. Extras recebem só o resumo do organizador.
 * A auditoria guarda a quantidade de extras, nunca os endereços.
 */
export async function resendEventWrapped(
  admin: AdminClient,
  eventId: string,
  extrasInput: unknown,
  actorId: string,
  confirmation: { confirmed: unknown; nonce: unknown },
  deps: WrappedProcessDeps = {},
): Promise<WrappedResendOutcome> {
  if (!isUuid(eventId) || !isUuid(actorId)) return { status: "not_found" };
  if (confirmation.confirmed !== true || !isUuid(confirmation.nonce)) return { status: "not_confirmed" };
  const parsed = parseExtraRecipients(extrasInput);
  if (!parsed.ok) return { status: "invalid_extras", error: parsed.error };
  const config = deps.config === undefined ? wrappedEmailConfig() : deps.config;
  if (!config) return { status: "not_configured" };
  const prior = await loadWrappedStatus(admin, eventId);
  if (!prior) return { status: "not_found" };
  if (!prior.adminSentAt && !prior.organizerSentAt) return { status: "not_sent" };
  const loaded = await loadPayload(admin, eventId);
  if (!loaded.ok) return { status: loaded.status };
  const payload = loaded.payload;
  if (!payload.ended) return { status: "not_ended" };

  const limit = await tryConsumeRateLimit(admin, RATE_LIMITS.wrappedResendPerEvent, eventId);
  if (limit !== "allowed") return { status: "too_soon" };

  const organizerEmail = deps.organizerEmail ?? defaultOrganizerEmail;
  const { recipients } = await resolveRecipients(admin, payload, config, organizerEmail);
  const extras = extrasBeyond(
    parsed.emails,
    recipients.map((recipient) => recipient.to),
  );
  if (recipients.length === 0 && extras.length === 0) {
    await releaseRateLimit(admin, RATE_LIMITS.wrappedResendPerEvent, eventId);
    return { status: "not_configured" };
  }

  const send = deps.send ?? sendWrappedEmail;
  const nonce = confirmation.nonce;
  let sent = 0;
  let failed = 0;
  for (const recipient of recipients) {
    const result = await send({
      config,
      to: recipient.to,
      content: buildWrappedEmail(recipient.role, payload, config.appUrl),
      idempotencyKey: `retrospectiva/${eventId}/reenvio/${nonce}/${recipient.role}`,
    });
    if (result === "sent") sent += 1;
    else failed += 1;
  }
  for (let index = 0; index < extras.length; index += 1) {
    const result = await send({
      config,
      to: extras[index] ?? "",
      content: buildWrappedEmail("organizador", payload, config.appUrl),
      idempotencyKey: `retrospectiva/${eventId}/reenvio/${nonce}/extra/${index}`,
    });
    if (result === "sent") sent += 1;
    else failed += 1;
  }
  if (sent === 0) await releaseRateLimit(admin, RATE_LIMITS.wrappedResendPerEvent, eventId);

  const { error: auditError } = await admin.rpc("log_audit", {
    p_actor: actorId,
    p_action: "retrospectiva_reenviada",
    p_event_id: eventId,
    p_order_id: null,
    p_organizer_id: payload.organizerId,
    p_details: { extra_count: extras.length },
  });
  if (auditError) console.error("[retrospectiva] Falha ao registrar o reenvio.", auditError.code);
  return { status: "ok", sent, failed, extra: extras.length };
}
