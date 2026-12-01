import "server-only";

import { ActionError } from "@/lib/action-result";
import { ORGANIZER_PIX_REQUIRED_MESSAGE } from "@/lib/organizer/errors";
import type { createServerClient } from "@/lib/supabase/server";

/**
 * Cliente da SESSÃO do organizador (RLS organizer_profiles_self_read), como em terms-gate:
 * o service_role não lê organizer_profiles. Só a coluna do tipo da chave é lida (as 4
 * colunas do PIX são todas nulas ou todas preenchidas, regra do banco).
 */
type SessionClient = Awaited<ReturnType<typeof createServerClient>>;

/** "pendente": a conta ainda não cadastrou o PIX. "desconhecido": falha na leitura. */
export type OrganizerPixStatus = "configurado" | "pendente" | "desconhecido";

export async function readOrganizerPixStatus(session: SessionClient, userId: string): Promise<OrganizerPixStatus> {
  try {
    const { data, error } = await session
      .from("organizer_profiles")
      .select("pix_key_type")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) {
      if (error) console.error("[organizador] Falha ao ler o PIX cadastrado.", { code: error.code });
      return "desconhecido";
    }
    return data.pix_key_type ? "configurado" : "pendente";
  } catch (error) {
    const name = error instanceof Error ? error.name : "desconhecido";
    console.error("[organizador] Falha ao ler o PIX cadastrado.", { name });
    return "desconhecido";
  }
}

/**
 * Antes de enviar evento para aprovação ou abrir vendas. Falha fechada; o banco confere
 * de novo (gatilho com ORG_ESTADO:sem_pix).
 */
export async function assertOrganizerPixConfigured(session: SessionClient, userId: string): Promise<void> {
  const status = await readOrganizerPixStatus(session, userId);
  if (status === "configurado") return;
  if (status === "pendente") throw new ActionError(ORGANIZER_PIX_REQUIRED_MESSAGE);
  throw new ActionError("Não foi possível conferir sua chave PIX agora. Tente de novo.");
}
