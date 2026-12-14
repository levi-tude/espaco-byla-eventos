import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return [full];
  });
}

describe("acesso da retrospectiva", () => {
  it("não tem página nem endereço próprio", () => {
    const routes = walk(join(ROOT, "src", "app")).filter((file) => /\/(page|route)\.tsx?$/.test(file));
    expect(routes.filter((file) => /retrospect/i.test(file))).toEqual([]);
    const players = walk(join(ROOT, "src")).filter((file) => readFileSync(file, "utf8").includes("buildCloseModel"));
    expect(players.length).toBeGreaterThan(0);
    expect(
      players.every(
        (file) => file.includes(`${join("src", "lib", "reports")}`) || file.includes(`${join("src", "components", "reports")}`),
      ),
    ).toBe(true);
  });

  it("o relatório só renderiza depois da checagem de quem está logado", () => {
    const organizer = readFileSync(join(ROOT, "src/app/organizador/eventos/[id]/relatorio/page.tsx"), "utf8");
    const team = readFileSync(join(ROOT, "src/app/equipe/eventos/[id]/relatorio/page.tsx"), "utf8");
    const organizerCsv = readFileSync(join(ROOT, "src/app/organizador/eventos/[id]/relatorio/csv/route.ts"), "utf8");
    const teamCsv = readFileSync(join(ROOT, "src/app/equipe/eventos/[id]/relatorio/csv/route.ts"), "utf8");
    expect(organizer.indexOf('access?.access !== "dono"')).toBeLessThan(organizer.indexOf("<ReportDocument"));
    expect(organizer.indexOf("event.organizer_id !== actor.userId")).toBeLessThan(organizer.indexOf("<ReportDocument"));
    expect(organizer.indexOf('actor?.kind !== "organizador"')).toBeLessThan(organizer.indexOf("<ReportDocument"));
    expect(team.indexOf("requireStaffUser")).toBeLessThan(team.indexOf("<ReportDocument"));
    expect(organizerCsv).toContain('actor?.kind !== "organizador"');
    expect(organizerCsv).toContain('access?.access !== "dono"');
    expect(teamCsv).toContain("requireStaffUser");
    const player = readFileSync(join(ROOT, "src/components/reports/Retrospective.tsx"), "utf8");
    expect(player).not.toMatch(/rpc\(|fetch\(|supabase|href=/);
    expect(player).toContain('type="button"');
  });
});
