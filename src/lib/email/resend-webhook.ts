import "server-only";

import { alertTeam, alertTeamSetup } from "@/lib/alerts/team-alert";
import { isUuid } from "@/lib/domain/ticket-types";
import { verifyResendWebhookSignature } from "@/lib/email/resend-webhook-signature";
import { createAdminClient } from "@/lib/supabase/admin";

export const TICKET_EMAIL_TAG_KIND = "tickets";
export const TICKET_EMAIL_TAG_ORDER_ID = "order_id";

const TICKET_EMAIL_EVENTS = new Set(["email.bounced", "email.suppressed"]);

type ResendWebhookEvent = {
  type?: unknown;
  data?: {
    to?: unknown;
    subject?: unknown;
    tags?: unknown;
    bounce?: { message?: unknown; type?: unknown };
  };
};

export type ResendWebhookResult =
  | { status: 200; body: { received: true; handled?: boolean } }
  | { status: 401; body: { error: "invalid signature" } }
  | { status: 503; body: { error: "webhook not configured" } };

export async function handleResendWebhook(
  request: Request,
): Promise<ResendWebhookResult> {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) {
    console.error(
      "[email] RESEND_WEBHOOK_SECRET não configurado: aviso de e-mail recusado sem processar.",
    );
    await alertMissingResendWebhookSecret();
    return { status: 503, body: { error: "webhook not configured" } };
  }

  const rawBody = await request.text();
  if (!verifyResendWebhookSignature(rawBody, request.headers, secret)) {
    console.warn("[email] Aviso do Resend com assinatura inválida recusado.");
    return { status: 401, body: { error: "invalid signature" } };
  }

  const event = parseEvent(rawBody);
  if (!event || !TICKET_EMAIL_EVENTS.has(event.type)) {
    return { status: 200, body: { received: true } };
  }

  const handled = await alertTicketEmailFailure(event);
  return { status: 200, body: { received: true, handled } };
}

async function alertMissingResendWebhookSecret() {
  try {
    await alertTeamSetup(
      createAdminClient(),
      "resend_webhook_sem_chave",
      [
        "O Resend enviou um aviso de e-mail, mas o site está sem a chave secreta dos avisos e recusou o aviso por segurança.",
        "Sem essa chave, a equipe não é avisada quando o e-mail do ingresso volta (bounce) ou fica bloqueado.",
        "Como resolver: no painel do Resend, em Webhooks, crie um aviso para https://acdheventos.com.br/api/resend/webhook nos eventos email.bounced e email.suppressed; copie a chave (whsec_…) e cadastre no ambiente de produção como RESEND_WEBHOOK_SECRET; depois faça um novo deploy.",
      ].join("\n\n"),
    );
  } catch (error) {
    console.error(
      "[alerta] Falha ao preparar alerta de configuração do Resend.",
      {
        error: error instanceof Error ? error.name : "desconhecido",
      },
    );
  }
}

async function alertTicketEmailFailure(event: {
  type: string;
  to: string | null;
  subject: string | null;
  orderId: string | null;
  taggedTickets: boolean;
  bounceMessage: string | null;
}): Promise<boolean> {
  const admin = createAdminClient();
  const orderId = await findRelatedOrder(admin, event.orderId, event.to);
  if (!orderId) {
    if (event.taggedTickets) {
      console.warn(
        "[email] Aviso de ingresso recusado sem pedido correspondente.",
        {
          type: event.type,
        },
      );
    }
    return false;
  }

  const kindLabel =
    event.type === "email.suppressed"
      ? "bloqueado (suppressed)"
      : "devolvido (bounce)";
  const details = [
    `O e-mail com o ingresso foi ${kindLabel}. A pessoa provavelmente não recebeu o ingresso.`,
    event.bounceMessage
      ? `Motivo informado pelo provedor: ${event.bounceMessage}`
      : "",
    "Entre em contato por outro canal, confirme o e-mail certo e reenvie o ingresso pela área da equipe.",
  ]
    .filter(Boolean)
    .join("\n\n");

  await alertTeam(admin, "email_ingresso_voltou", orderId, details);
  return true;
}

async function findRelatedOrder(
  admin: ReturnType<typeof createAdminClient>,
  taggedOrderId: string | null,
  recipient: string | null,
): Promise<string | null> {
  if (taggedOrderId && isUuid(taggedOrderId)) {
    const { data } = await admin
      .from("orders")
      .select("id")
      .eq("id", taggedOrderId)
      .maybeSingle();
    if (data?.id) return data.id;
  }
  if (!recipient) return null;
  const { data } = await admin
    .from("orders")
    .select("id")
    .eq("buyer_email", recipient)
    .in("status", ["pago", "aguardando_decisao", "estornado"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.id ?? null;
}

function parseEvent(rawBody: string): {
  type: string;
  to: string | null;
  subject: string | null;
  orderId: string | null;
  taggedTickets: boolean;
  bounceMessage: string | null;
} | null {
  let parsed: ResendWebhookEvent;
  try {
    parsed = JSON.parse(rawBody) as ResendWebhookEvent;
  } catch {
    return null;
  }
  if (typeof parsed?.type !== "string") return null;
  const tags = readTags(parsed.data?.tags);
  const to = firstRecipient(parsed.data?.to);
  const bounceMessage =
    parsed.data?.bounce && typeof parsed.data.bounce.message === "string"
      ? parsed.data.bounce.message
      : null;
  return {
    type: parsed.type,
    to,
    subject:
      typeof parsed.data?.subject === "string" ? parsed.data.subject : null,
    orderId: tags[TICKET_EMAIL_TAG_ORDER_ID] ?? null,
    taggedTickets: tags[TICKET_EMAIL_TAG_KIND] === TICKET_EMAIL_TAG_KIND,
    bounceMessage,
  };
}

function readTags(raw: unknown): Record<string, string> {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const tags: Record<string, string> = {};
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const record = item as { name?: unknown; value?: unknown };
      if (typeof record.name === "string" && typeof record.value === "string") {
        tags[record.name] = record.value;
      }
    }
    return tags;
  }
  if (typeof raw === "object") {
    const tags: Record<string, string> = {};
    for (const [name, value] of Object.entries(
      raw as Record<string, unknown>,
    )) {
      if (typeof value === "string") tags[name] = value;
    }
    return tags;
  }
  return {};
}

function firstRecipient(to: unknown): string | null {
  if (typeof to === "string" && to.trim()) return to.trim().toLowerCase();
  if (Array.isArray(to) && typeof to[0] === "string" && to[0].trim()) {
    return to[0].trim().toLowerCase();
  }
  return null;
}
