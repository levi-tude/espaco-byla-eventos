import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const FILE = "20261130140000_assign_house_event_organizer.sql";

function migration() {
  return readFileSync(path.resolve(__dirname, "../../supabase/migrations", FILE), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

function section(name: string) {
  const sql = readFileSync(path.resolve(__dirname, "../../supabase/migrations", FILE), "utf8");
  const start = sql.indexOf(`-- @@${name}`);
  const end = sql.indexOf(`-- @@end ${name}`);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

describe("migration assign_house_event_organizer", () => {
  const sql = migration();

  it("não apaga tabela, coluna nem dados", () => {
    expect(sql).not.toMatch(/drop table|drop column|delete from/i);
  });

  it("o gatilho só libera sem dono → com dono dentro do fluxo interno", () => {
    const fn = section("events_guard_organizer");
    expect(fn).toContain("byla.organizer_flow");
    expect(fn).toContain("old.organizer_id is null");
    expect(fn).toContain("new.organizer_id is not null");
    expect(fn).toContain("ORG_DONO: O dono do evento não muda.");
  });

  it("a função é só do Admin, exige organizador ativo e evento da casa", () => {
    const fn = section("assign_house_event_organizer");
    expect(fn).toContain("staff_is_admin(p_admin)");
    expect(fn).toContain("organizer_is_active(p_organizer_id)");
    expect(fn).toContain("v_event.organizer_id is not null");
    expect(fn).toContain("set_config('byla.organizer_flow', 'on', true)");
    expect(fn).toContain("evento_dono_atribuido");
  });

  it("não mexe em aprovação nem abre vendas", () => {
    const fn = section("assign_house_event_organizer");
    expect(fn).not.toMatch(/approval_status\s*=/);
    expect(fn).not.toMatch(/sales_open\s*=/);
    expect(fn).toMatch(/set organizer_id = p_organizer_id, updated_at = now\(\)/);
  });

  it("a ação de auditoria entra no CHECK e a função fica só para service_role", () => {
    expect(sql).toContain("'evento_dono_atribuido'");
    expect(sql).toContain(
      "revoke all on function public.assign_house_event_organizer(uuid, uuid, uuid) from public, anon, authenticated, service_role;",
    );
    expect(sql).toContain(
      "grant execute on function public.assign_house_event_organizer(uuid, uuid, uuid) to service_role;",
    );
  });
});
