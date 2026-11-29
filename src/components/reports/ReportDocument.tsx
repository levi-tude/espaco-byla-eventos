import type { ReactNode } from "react";

import { EventReportScreen } from "@/components/reports/EventReportScreen";
import { formatSessionTime } from "@/lib/datetime";
import { reportHourLabel, reportWhenLabel } from "@/lib/reports/chrome";
import type { ManualEntries } from "@/lib/reports/manual-entries";
import { buildReportView, type AdminFinance, type EventReport, type MoneyAudience, type OrganizerFinance } from "@/lib/reports/model";

export function ReportDocument({
  eventName,
  report,
  money,
  admin,
  organizer,
  sessionId,
  basePath,
  backHref,
  backLabel,
  printMode = false,
  manual = null,
  manualAction = null,
  wrappedAction = null,
}: {
  eventName: string;
  report: EventReport;
  money: MoneyAudience;
  admin: AdminFinance | null;
  organizer: OrganizerFinance | null;
  sessionId: string | null;
  basePath: string;
  backHref: string;
  backLabel: string;
  printMode?: boolean;
  manual?: ManualEntries | null;
  manualAction?: ReactNode;
  wrappedAction?: ReactNode;
}) {
  const labels = new Map(report.sessions.map((session) => [session.id, reportHourLabel(session.startsAt)]));
  const view = buildReportView({
    money,
    report,
    admin,
    organizer,
    sessionId,
    sessionLabels: labels,
    manual,
  });
  const query = sessionId ? `?sessao=${encodeURIComponent(sessionId)}` : "";
  const links = [
    { href: basePath, label: "Todas", current: !sessionId },
    ...report.sessions.map((session) => ({
      href: `${basePath}?sessao=${session.id}`,
      label: reportHourLabel(session.startsAt),
      current: session.id === sessionId,
    })),
  ];

  return (
    <EventReportScreen
      backHref={backHref}
      backLabel={backLabel}
      csvHref={`${basePath}/csv${query}`}
      eventName={eventName}
      printHref={`${basePath}/imprimir${query}`}
      manualAction={manualAction}
      wrappedAction={wrappedAction}
      printMode={printMode}
      sessionLinks={links}
      updatedLabel={formatSessionTime(report.generatedAt)}
      view={view}
      whenLabel={reportWhenLabel(report.sessions)}
    />
  );
}
