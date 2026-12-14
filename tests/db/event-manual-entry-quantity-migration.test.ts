import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const raw = readFileSync(
  join(__dirname, "..", "..", "supabase", "migrations", "20261214200000_event_manual_entry_quantity_method.sql"),
  "utf8",
);

describe("migração de quantidade e forma de pagamento fora do site", () => {
  it("é aditiva, desliga o gatilho só no backfill e não leva nome nem conta", () => {
    expect(raw).toContain("add column if not exists quantity");
    expect(raw).toContain("add column if not exists payment_method");
    expect(raw).toContain("disable trigger event_manual_entries_immutable");
    expect(raw).toContain("enable trigger event_manual_entries_immutable");
    expect(raw).toContain("payment_method in ('pix', 'cartao', 'maquininha', 'outro')");
    expect(raw).not.toMatch(/buyer_|pix_key/i);
    expect(raw).not.toMatch(/joyce|julia|danielle|cinthia/i);
    expect(raw.match(/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'::uuid/gi)?.length).toBe(6);
  });

  it("a leitura do e-mail devolve quantidade e forma, sem conta de destino", () => {
    const start = raw.indexOf("-- @@event_wrapped_off_platform");
    const end = raw.indexOf("-- @@end event_wrapped_off_platform");
    const fn = raw.slice(start, end);
    expect(fn).toContain("'quantity'");
    expect(fn).toContain("'payment_method'");
    expect(fn).not.toContain("destination_account");
    expect(raw).toContain("grant execute on function public.event_wrapped_off_platform(uuid) to service_role;");
    expect(raw).not.toMatch(/grant execute on function public\.event_wrapped_off_platform[^;]*to authenticated/);
  });
});
