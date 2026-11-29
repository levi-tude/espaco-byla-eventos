import { NextResponse } from "next/server";

import { runEventWrappedEmails } from "@/lib/reports/wrapped-process";
import { bearerMatches } from "@/lib/security/bearer";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 60;

/**
 * Depois do D+1 (Brasília) do fim da última sessão, envia a retrospectiva
 * para o Admin e para o organizador dono. Também roda no keep-alive diário.
 * Protegido por `Authorization: Bearer <CRON_SECRET>`. Sem a variável, recusa sempre.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[retrospectiva] Chamada recusada: CRON_SECRET não configurado.");
  }
  if (!bearerMatches(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const result = await runEventWrappedEmails(createAdminClient());
  if (result.status === "not_configured") {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
  if (result.status === "error") {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  const { events, sent, failed, skipped } = result;
  return NextResponse.json({ ok: true, events, sent, failed, skipped });
}
