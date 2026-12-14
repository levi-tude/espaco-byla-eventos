import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const FILE = "20261214183000_event_wrapped_off_platform_resend.sql";
const raw = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", FILE), "utf8");
const sql = raw.replace(/--.*$/gm, "").toLowerCase();

function section(name: string): string {
  const start = raw.indexOf(`-- @@${name}`);
  const end = raw.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return raw.slice(start, end).replace(/--.*$/gm, "").toLowerCase();
}

describe("migration do fora da plataforma na retrospectiva", () => {
  it("só lê tipo, descrição e valor, e não abre a tabela", () => {
    const fn = section("event_wrapped_off_platform");
    expect(fn).toContain("event_manual_entries");
    expect(fn).toContain("'kind'");
    expect(fn).toContain("'description'");
    expect(fn).toContain("'amount_cents'");
    expect(fn).toContain("diferenca_meia");
    expect(fn).toContain("meia_fora");
    expect(fn).toContain("inteira_fora");
    expect(fn).toContain("correcao");
    expect(fn).not.toContain("destination_account");
    expect(fn).not.toContain("note");
    expect(fn).not.toMatch(/buyer_|public_token|pix_key|@/);
    expect(sql).toContain("security definer");
    expect(sql).toContain("set search_path = ''");
    expect(sql).toContain(
      "revoke all on function public.event_wrapped_off_platform(uuid) from public, anon, authenticated, service_role;",
    );
    expect(sql).toContain("grant execute on function public.event_wrapped_off_platform(uuid) to service_role;");
    expect(sql).not.toMatch(/grant execute[^;]*to authenticated/);
    expect(sql).not.toMatch(/grant execute[^;]*to anon/);
  });

  it("não reabre o envio automático nem apaga o que já foi enviado", () => {
    expect(sql).not.toContain("claim_event_wrapped_email");
    expect(sql).not.toContain("list_due_event_wrapped");
    expect(sql).not.toContain("delete from");
    expect(sql).not.toContain("sent_at");
    expect(sql).toContain("'retrospectiva_reenviada'");
    expect(raw).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(raw).not.toMatch(/@example\.|@gmail\.|levidavitude/i);
  });
});
