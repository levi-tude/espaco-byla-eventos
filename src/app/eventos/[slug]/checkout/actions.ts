"use server";

import { ActionError, type ActionResult, runAction } from "@/lib/action-result";
import {
  capacityRefusalMessage,
  categoryRefusalMessage,
  type CheckoutAvailability,
  MAX_PEOPLE_PER_ORDER,
  type QuotaKind,
  toCheckoutAvailability,
  typeRefusalMessage,
} from "@/lib/domain/availability";
import { loadEventAvailability, loadSessionAvailability } from "@/lib/domain/event-availability";
import { isPublicTokenFormat } from "@/lib/domain/public-token";
import { SERVICE_FEE_CHANGED_MESSAGE } from "@/lib/domain/service-fee";
import { SALES_CLOSED_MESSAGE } from "@/lib/domain/sessions";
import { isUuid, TICKET_TYPE_LIMITS } from "@/lib/domain/ticket-types";
import { createPublicToken } from "@/lib/domain/tickets";
import { PRIVACY_POLICY_VERSION } from "@/lib/legal/privacy";
import { CHECKOUT_ACCEPTANCE_REQUIRED_MESSAGE, TERMS_VERSION } from "@/lib/legal/terms";
import { getPaymentProvider } from "@/lib/payments/provider";
import { BOT_BLOCKED_MESSAGE, isBotRequest } from "@/lib/security/bot";
import {
  clientIp,
  consumeRateLimit,
  RATE_LIMIT_MESSAGE,
  RATE_LIMITS,
} from "@/lib/security/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  unlockCodeHashCandidates,
  normalizeUnlockCode,
  readUnlockCookie,
  unlockedTypeIds,
  writeUnlockCookie,
} from "@/lib/tickets/unlock-code";

export type CheckoutInput = {
  slug: string;
  /** Sessão escolhida; sem ela, o banco usa a sessão única (e recusa se houver mais). */
  sessionId?: string | null;
  items: { ticketTypeId: string; qty: number }[];
  buyer: { name: string; email: string; phone?: string };
  acceptedPrivacy: boolean;
  acceptedTerms: boolean;
  /** Percentual e mínimo efetivos da taxa que a tela mostrou; o banco confere. */
  expectedFee?: { rateBps: number; minCents: number };
  /** Token da verificação anti-robô gerado no navegador para a ação "checkout". */
  humanToken?: string | null;
};

// Em produção o Next esconde a mensagem de erros lançados em Server Actions;
// por isso os erros esperados voltam como resultado.
export type CheckoutResult =
  | { publicToken: string }
  | { error: string; availability?: CheckoutAvailability; feeChanged?: true };

const INVALID_QUANTITIES_MESSAGE = "Selecione quantidades válidas de ingressos.";
const LIMIT_MESSAGE = `Selecione no máximo ${MAX_PEOPLE_PER_ORDER} pessoas por compra.`;
const SESSION_CHOICE_MESSAGE = "Escolha a sessão na página do evento e tente de novo.";
const UNAVAILABLE_MESSAGE =
  "Um dos tipos de ingresso escolhidos não está mais à venda. Atualize a página e escolha de novo.";
const UNLOCK_FAILED_MESSAGE =
  "Não foi possível liberar com este código. Confira e tente de novo.";
const RESTRICTED_TYPE_MESSAGE =
  "Um dos tipos escolhidos precisa de código de acesso. Informe o código e tente de novo.";
const RESTRICTED_CHECK_FAILED_MESSAGE =
  "Não foi possível conferir os ingressos agora. Tente de novo em instantes.";

async function activeSessionCount(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
): Promise<number> {
  const { count } = await admin
    .from("event_sessions")
    .select("id", { count: "exact", head: true })
    .eq("event_id", eventId)
    .eq("status", "ativa")
    .is("archived_at", null);
  return count ?? 0;
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** `undefined` = tela antiga (sem conferência); `null` = termos adulterados. */
function parseExpectedFee(
  raw: unknown,
): { rateBps: number; minCents: number } | undefined | null {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object") return null;
  const { rateBps, minCents } = raw as Record<string, unknown>;
  return isIntegerIn(rateBps, 0, 2000) && isIntegerIn(minCents, 0, 1000)
    ? { rateBps, minCents }
    : null;
}

/** Tamanhos máximos dos dados do comprador (e-mail: limite do endereço SMTP). */
const BUYER_LIMITS = { nameMax: 120, emailMax: 254, phoneMax: 32 } as const;
const BUYER_DATA_MESSAGE = "Confira seus dados e tente de novo.";

export async function startCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  const rawBuyer: Partial<Record<"name" | "email" | "phone", unknown>> =
    input?.buyer && typeof input.buyer === "object" ? input.buyer : {};
  const phoneOk =
    rawBuyer.phone === undefined ||
    rawBuyer.phone === null ||
    (typeof rawBuyer.phone === "string" && rawBuyer.phone.trim().length <= BUYER_LIMITS.phoneMax);
  if (
    typeof rawBuyer.name !== "string" ||
    typeof rawBuyer.email !== "string" ||
    rawBuyer.name.trim().length > BUYER_LIMITS.nameMax ||
    rawBuyer.email.trim().length > BUYER_LIMITS.emailMax ||
    !phoneOk ||
    typeof input.slug !== "string" ||
    input.slug.length > 200
  ) {
    return { error: BUYER_DATA_MESSAGE };
  }
  const buyer = {
    name: rawBuyer.name.trim(),
    email: rawBuyer.email.trim().toLowerCase(),
    phone: typeof rawBuyer.phone === "string" ? rawBuyer.phone.trim() || null : null,
  };
  if (!Array.isArray(input.items) || input.items.length > TICKET_TYPE_LIMITS.maxTypes) {
    return { error: INVALID_QUANTITIES_MESSAGE };
  }
  const expectedFee = parseExpectedFee(input.expectedFee);
  if (expectedFee === null) return { error: INVALID_QUANTITIES_MESSAGE };
  const sessionId = input.sessionId ?? null;
  if (sessionId !== null && (typeof sessionId !== "string" || !isUuid(sessionId))) {
    return { error: SESSION_CHOICE_MESSAGE };
  }
  const quantities = new Map<string, number>();
  for (const item of input.items) {
    if (
      !item ||
      !isUuid(item.ticketTypeId) ||
      quantities.has(item.ticketTypeId) ||
      !Number.isInteger(item.qty) ||
      item.qty < 0 ||
      item.qty > MAX_PEOPLE_PER_ORDER
    ) {
      return { error: INVALID_QUANTITIES_MESSAGE };
    }
    quantities.set(item.ticketTypeId, item.qty);
  }

  // Cada unidade tem ao menos 1 pessoa; o total exato de pessoas o banco confere.
  const units = [...quantities.values()].reduce((sum, qty) => sum + qty, 0);
  if (!input.slug.trim() || !buyer.name || !buyer.email.includes("@")) {
    return { error: "Preencha nome e e-mail para continuar." };
  }
  if (units === 0) {
    return { error: "Selecione pelo menos um ingresso." };
  }
  if (units > MAX_PEOPLE_PER_ORDER) {
    return { error: LIMIT_MESSAGE };
  }
  if (input.acceptedPrivacy !== true || input.acceptedTerms !== true) {
    return { error: CHECKOUT_ACCEPTANCE_REQUIRED_MESSAGE };
  }

  if (await isBotRequest(input.humanToken, "checkout")) return { error: BOT_BLOCKED_MESSAGE };

  const admin = createAdminClient();
  const withinLimits =
    (await consumeRateLimit(admin, RATE_LIMITS.checkoutPerIp, await clientIp())) &&
    (await consumeRateLimit(
      admin,
      RATE_LIMITS.checkoutPerEmail,
      `${input.slug}:${buyer.email}`,
    ));
  if (!withinLimits) return { error: RATE_LIMIT_MESSAGE };

  const { data: event, error: eventError } = await admin
    .from("events")
    .select("id, capacity")
    .eq("slug", input.slug)
    .maybeSingle();

  if (eventError || !event) return { error: "Evento não encontrado." };

  const selectedIds = [...quantities.entries()]
    .filter(([, qty]) => qty > 0)
    .map(([ticketTypeId]) => ticketTypeId);
  // Tipo restrito liberado → hash do código (vai no item; o banco confere de novo).
  const unlockHashByType = new Map<string, string>();
  if (selectedIds.length) {
    const { data: lockedTypes, error: lockedError } = await admin
      .from("ticket_types")
      .select("id, unlock_code_hash")
      .eq("event_id", event.id)
      .in("id", selectedIds)
      .not("unlock_code_hash", "is", null);
    // Falha fechada: sem saber quais tipos exigem código, não cria o pedido.
    if (lockedError) {
      console.error("[checkout] Falha ao conferir tipos com código.", lockedError.code);
      return { error: RESTRICTED_CHECK_FAILED_MESSAGE };
    }
    const locked = (lockedTypes ?? []).filter((row) => row.unlock_code_hash);
    if (locked.length) {
      const unlock = await readUnlockCookie(event.id);
      const allowed = unlock
        ? unlockedTypeIds(
            locked.map((row) => ({ id: row.id, unlock_code_hash: row.unlock_code_hash })),
            unlock.codeHash,
          )
        : new Set<string>();
      if (!unlock || locked.some((row) => !allowed.has(row.id))) {
        return { error: RESTRICTED_TYPE_MESSAGE };
      }
      for (const row of locked) unlockHashByType.set(row.id, unlock.codeHash);
    }
  }

  const publicToken = createPublicToken();
  const provider = getPaymentProvider();
  const items = [...quantities.entries()]
    .filter(([, qty]) => qty > 0)
    .map(([ticketTypeId, qty]) => {
      const unlockCodeHash = unlockHashByType.get(ticketTypeId);
      return unlockCodeHash
        ? { ticket_type_id: ticketTypeId, qty, unlock_code_hash: unlockCodeHash }
        : { ticket_type_id: ticketTypeId, qty };
    });
  const { data: order, error: orderError } = await admin
    .rpc("create_checkout_order", {
      p_event_id: event.id,
      p_buyer_name: buyer.name,
      p_buyer_email: buyer.email,
      p_buyer_phone: buyer.phone,
      p_payment_provider: provider.name,
      p_public_token: publicToken,
      p_items: items,
      p_privacy_policy_version: PRIVACY_POLICY_VERSION,
      p_terms_version: TERMS_VERSION,
      ...(sessionId ? { p_session_id: sessionId } : {}),
      ...(expectedFee
        ? {
            p_expected_fee_rate_bps: expectedFee.rateBps,
            p_expected_fee_min_cents: expectedFee.minCents,
          }
        : {}),
    })
    .single();

  if (orderError || !order) {
    return checkoutRefusal(admin, event.id, sessionId, orderError?.message ?? "");
  }

  return { publicToken };
}

/** Traduz a recusa do banco e devolve a disponibilidade atual para a tela se ajustar. */
async function checkoutRefusal(
  admin: ReturnType<typeof createAdminClient>,
  eventId: string,
  sessionId: string | null,
  message: string,
): Promise<CheckoutResult> {
  if (message.includes("TAXA_MUDOU")) {
    return { error: SERVICE_FEE_CHANGED_MESSAGE, feeChanged: true };
  }
  const typeSoldOut = message.match(/ESGOTADO_TIPO:([0-9a-f-]{36}):(\d+)/i);
  const categorySoldOut = message.match(/ESGOTADO_CATEGORIA:(inteira|meia):(\d+)/);
  if (message.includes("ESGOTADO_EVENTO") || typeSoldOut || categorySoldOut) {
    const availability = sessionId
      ? await loadSessionAvailability(admin, sessionId)
      : await loadEventAvailability(admin, { id: eventId });
    let error = capacityRefusalMessage(availability);
    if (categorySoldOut) {
      error = categoryRefusalMessage(
        categorySoldOut[1] as QuotaKind,
        Number(categorySoldOut[2]),
      );
    } else if (typeSoldOut) {
      const { data: type } = await admin
        .from("ticket_types")
        .select("name")
        .eq("id", typeSoldOut[1])
        .maybeSingle();
      error = typeRefusalMessage(type?.name ?? "Este ingresso", Number(typeSoldOut[2]));
    }
    return {
      error,
      ...(availability ? { availability: toCheckoutAvailability(availability) } : {}),
    };
  }
  if (message.includes("LIMITE_PESSOAS")) return { error: LIMIT_MESSAGE };
  if (message.includes("TIPO_RESTRITO")) return { error: RESTRICTED_TYPE_MESSAGE };
  if (message.includes("TIPO_INDISPONIVEL")) return { error: UNAVAILABLE_MESSAGE };
  // SESSAO_ENCERRADA: venda fechada pela equipe ou 5 min depois do início.
  const multi = sessionId !== null && (await activeSessionCount(admin, eventId)) > 1;
  if (
    message.includes("SESSAO_ENCERRADA") ||
    message.includes("vendas deste evento estão fechadas")
  ) {
    return { error: multi ? SALES_CLOSED_MESSAGE : "As vendas deste evento estão fechadas." };
  }
  if (message.includes("SESSAO_INDISPONIVEL")) {
    return {
      error: multi
        ? "Esta sessão não está mais disponível. Escolha outra sessão."
        : sessionId === null && message.includes("Escolha a sessão")
          ? SESSION_CHOICE_MESSAGE
          : "Este evento não está disponível para compra no momento.",
    };
  }
  return { error: "Não foi possível criar o pedido." };
}

export type PendingOrderLookup =
  | { state: "awaiting_payment"; expiresAt: string }
  | { state: "paid" }
  | { state: "none" };

/**
 * Pedido guardado no carrinho do navegador: diz se ainda aguarda pagamento dentro
 * da reserva, para o checkout oferecer "Continuar pagamento" em vez de criar outro.
 * Só leitura e exige o token secreto do pedido; por isso sem verificação anti-robô.
 */
export async function findPendingOrder(
  slug: string,
  publicToken: string,
): Promise<PendingOrderLookup> {
  if (
    typeof slug !== "string" ||
    !slug.trim() ||
    slug.length > 200 ||
    !isPublicTokenFormat(publicToken)
  ) {
    return { state: "none" };
  }

  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();
  if (!event) return { state: "none" };

  const { data: order } = await admin
    .from("orders")
    .select("status, expires_at")
    .eq("public_token", publicToken)
    .eq("event_id", event.id)
    .maybeSingle();
  if (!order) return { state: "none" };
  if (order.status === "pago") return { state: "paid" };
  if (
    order.status === "pendente" &&
    order.expires_at &&
    Date.parse(order.expires_at) > Date.now()
  ) {
    return { state: "awaiting_payment", expiresAt: order.expires_at };
  }
  return { state: "none" };
}

/**
 * Libera tipos com código compartilhado neste navegador (cookie HttpOnly).
 * Sempre a mesma mensagem se o código não bater — não revela quais tipos existem.
 */
export async function unlockTicketTypes(
  slug: string,
  code: string,
): Promise<ActionResult<{ unlocked: number }>> {
  return runAction(async () => {
    if (typeof slug !== "string" || !slug.trim() || slug.length > 200) {
      throw new ActionError(UNLOCK_FAILED_MESSAGE);
    }
    const normalized = normalizeUnlockCode(code);
    if (!normalized) throw new ActionError(UNLOCK_FAILED_MESSAGE);

    const admin = createAdminClient();
    if (!(await consumeRateLimit(admin, RATE_LIMITS.ticketUnlockPerIp, await clientIp()))) {
      throw new ActionError(RATE_LIMIT_MESSAGE);
    }

    const { data: event } = await admin
      .from("events")
      .select("id")
      .eq("slug", slug.trim())
      .maybeSingle();
    if (!event) throw new ActionError(UNLOCK_FAILED_MESSAGE);

    // HMAC com segredo (formato novo) ou SHA-256 antigo, até o código ser salvo de novo.
    const candidates = unlockCodeHashCandidates(normalized);
    const { data: types, error: typesError } = await admin
      .from("ticket_types")
      .select("id, unlock_code_hash")
      .eq("event_id", event.id)
      .in("unlock_code_hash", candidates)
      .neq("kind", "cortesia")
      .is("archived_at", null)
      .eq("active", true);
    if (typesError) {
      console.error("[checkout] Falha ao conferir código de ingresso.", typesError.code);
      throw new ActionError(UNLOCK_FAILED_MESSAGE);
    }

    const codeHash = candidates.find((hash) =>
      (types ?? []).some((type) => type.unlock_code_hash === hash),
    );
    const unlocked = codeHash
      ? (types ?? []).filter((type) => type.unlock_code_hash === codeHash).length
      : 0;
    if (!codeHash || unlocked === 0) throw new ActionError(UNLOCK_FAILED_MESSAGE);
    if (!(await writeUnlockCookie(event.id, codeHash))) {
      console.error("[checkout] Falha ao gravar cookie de código de ingresso.");
      throw new ActionError(UNLOCK_FAILED_MESSAGE);
    }
    return { unlocked };
  }, UNLOCK_FAILED_MESSAGE);
}
