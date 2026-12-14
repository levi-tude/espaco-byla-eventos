"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { cx } from "@/components/ui/cx";
import type { CloseBar, CloseModel, OffPlatformMethod } from "@/lib/reports/close-dashboard";

const METHODS: { id: OffPlatformMethod | "todas"; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "maquininha", label: "Maquininha" },
  { id: "pix", label: "Pix em outra conta" },
  { id: "cartao", label: "Cartão presencial" },
  { id: "outro", label: "Outro" },
];

function Bars({ rows, empty }: { rows: CloseBar[]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-byla-muted">{empty}</p>;
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <ul className="grid gap-3">
      {rows.map((row) => (
        <li key={`${row.label}-${row.display}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{row.label}</span>
            <span className="shrink-0 tabular-nums text-byla-muted">{row.display}</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-byla-border">
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.max(row.value > 0 ? 6 : 0, (row.value / max) * 100)}%`, backgroundColor: row.color }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Gauge({
  label,
  percent,
  occupied,
  capacity,
  cancelled,
}: {
  label: string;
  percent: number;
  occupied: number;
  capacity: number;
  cancelled: boolean;
}) {
  const radius = 36;
  const length = 2 * Math.PI * radius;
  const slice = (Math.max(0, Math.min(percent, 100)) / 100) * length;
  const color = cancelled ? "#A1A1AA" : percent >= 90 ? "#FFBD38" : "#4080FC";
  return (
    <figure className="flex items-center gap-3 rounded-2xl border border-byla-border bg-byla-overlay p-3">
      <svg aria-hidden className="h-20 w-20 shrink-0" viewBox="0 0 100 100">
        <circle className="text-byla-border" cx="50" cy="50" fill="none" r={radius} stroke="currentColor" strokeWidth="8" />
        <circle
          cx="50"
          cy="50"
          fill="none"
          r={radius}
          stroke={color}
          strokeDasharray={`${slice} ${length - slice}`}
          strokeLinecap="round"
          strokeWidth="8"
          transform="rotate(-90 50 50)"
        />
        <text fill="currentColor" fontSize="16" fontWeight="700" textAnchor="middle" x="50" y="54">
          {percent}%
        </text>
      </svg>
      <figcaption className="min-w-0">
        <p className="truncate font-semibold">{label}</p>
        <p className="text-sm text-byla-muted">
          {occupied} de {capacity} lugares
        </p>
      </figcaption>
    </figure>
  );
}

function SessionLinks({
  links,
  fixed,
}: {
  links: { href: string; label: string; current: boolean }[];
  fixed?: boolean;
}) {
  if (links.length <= 1) return null;
  return (
    <nav
      aria-label="Sessão do fechamento"
      className={cx(
        fixed
          ? "no-print fixed inset-x-0 bottom-0 z-40 border-t border-byla-border bg-byla-surface/95 px-3 py-2 backdrop-blur sm:hidden"
          : "flex flex-wrap gap-2",
      )}
      style={fixed ? { paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" } : undefined}
    >
      <div className={cx(fixed && "flex gap-2 overflow-x-auto")}>
        {links.map((link) => (
          <Link
            aria-current={link.current ? "page" : undefined}
            className={cx(
              "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium",
              link.current ? "border-[#ffbd38] bg-[#ffbd38] text-black" : "border-byla-border text-foreground",
            )}
            href={link.href}
            key={link.href}
          >
            {link.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}

export function CloseDashboard({
  model,
  sessionLinks,
  stickySessions = true,
  desktopSessions = false,
}: {
  model: CloseModel;
  sessionLinks: { href: string; label: string; current: boolean }[];
  stickySessions?: boolean;
  /** Filtro no topo. Na página ele fica fora, para não repetir. */
  desktopSessions?: boolean;
}) {
  const [method, setMethod] = useState<OffPlatformMethod | "todas">("todas");
  const payments = useMemo(
    () => (method === "todas" ? model.payments : model.payments.filter((card) => card.method === method)),
    [method, model.payments],
  );
  const available = new Set(model.payments.map((card) => card.method));

  return (
    <section aria-label="Fechamento do evento" className="overflow-hidden rounded-3xl border border-byla-border bg-byla-surface">
      <div className="h-1.5 bg-gradient-to-r from-[#4080FC] via-[#7EB6FF] to-[#FFBD38]" />
      <div className="grid gap-6 p-4 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.16em] text-byla-accent-text">Fechamento</p>
            <h2 className="font-display text-3xl tracking-wide sm:text-4xl">Retrospectiva</h2>
            <p className="mt-1 text-sm text-byla-muted">
              {model.scoped ? "Números desta sessão." : "Números do evento inteiro."} Os mesmos do relatório.
            </p>
          </div>
          {desktopSessions ? <SessionLinks links={sessionLinks} /> : null}
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {model.kpis.map((card) => (
            <article className="rounded-2xl border border-byla-border bg-byla-overlay p-3" key={card.id}>
              <p className="text-xs font-semibold uppercase tracking-wide text-byla-muted">{card.label}</p>
              <p
                className={cx(
                  "mt-2 text-2xl font-semibold tabular-nums sm:text-3xl",
                  card.tone === "good" && "text-byla-success",
                  card.tone === "accent" && "text-byla-accent-text",
                )}
              >
                {card.value}
              </p>
              {card.hint ? <p className="mt-1 text-sm text-byla-muted">{card.hint}</p> : null}
            </article>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {model.channelTitle ? (
            <article className="rounded-2xl border border-byla-border p-4">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-byla-accent-text">{model.channelTitle}</h3>
              <div className="mt-4">
                <Bars empty="Ainda não há receita neste recorte." rows={model.channel} />
              </div>
            </article>
          ) : null}
          <article className="rounded-2xl border border-byla-border p-4">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-byla-accent-text">{model.sessionTitle}</h3>
            <p className="mt-1 text-sm text-byla-muted">{model.sessionHint}</p>
            <div className="mt-4">
              <Bars empty="Ainda não há sessão neste recorte." rows={model.sessions} />
            </div>
          </article>
          <article className="rounded-2xl border border-byla-border p-4">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-byla-accent-text">{model.typeTitle}</h3>
            <p className="mt-1 text-sm text-byla-muted">{model.typeHint}</p>
            <div className="mt-4">
              <Bars empty="Ainda não há ingressos válidos no site." rows={model.types} />
            </div>
          </article>
          <article className="rounded-2xl border border-byla-border p-4">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-byla-accent-text">Lotação por sessão</h3>
            <p className="mt-1 text-sm text-byla-muted">Contra a capacidade. Capacitação não ocupa lugar.</p>
            {model.gauges.length ? (
              <div className="mt-4 grid gap-3">
                {model.gauges.map((gauge) => (
                  <Gauge key={gauge.id} {...gauge} />
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-byla-muted">Ainda não há sessão neste recorte.</p>
            )}
          </article>
        </div>

        {model.showOffPlatform ? (
          <article className="rounded-2xl border border-byla-border p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-byla-accent-text">Fora da plataforma</h3>
                <p className="mt-1 text-sm text-byla-muted">Só o primeiro nome. Sem e-mail, telefone ou código.</p>
              </div>
              {model.paymentTotal ? (
                <p className="text-lg font-semibold tabular-nums text-byla-success">{model.paymentTotal}</p>
              ) : null}
            </div>
            {model.offPlatformNote ? <p className="mt-3 text-sm text-byla-muted">{model.offPlatformNote}</p> : null}
            {model.payments.length ? (
              <div className="mt-4 flex gap-2 overflow-x-auto" role="group" aria-label="Forma do pagamento fora da plataforma">
                {METHODS.filter((item) => item.id === "todas" || available.has(item.id)).map((item) => (
                  <button
                    aria-pressed={method === item.id}
                    className={cx(
                      "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium",
                      method === item.id ? "border-[#4080FC] bg-[#4080FC] text-white" : "border-byla-border",
                    )}
                    key={item.id}
                    onClick={() => setMethod(item.id)}
                    type="button"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            {payments.length ? (
              <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                {payments.map((card, index) => (
                  <li className="rounded-2xl bg-byla-overlay p-3" key={`${card.firstName}-${card.detail}-${index}`}>
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-semibold">{card.firstName}</p>
                      <p className="shrink-0 font-semibold tabular-nums">{card.amount}</p>
                    </div>
                    <p className="mt-1 text-sm text-byla-muted">{card.detail}</p>
                    <p className="mt-2 inline-flex min-h-8 items-center rounded-full bg-[#ffbd38]/20 px-3 text-sm font-medium text-byla-accent-text">
                      {card.methodLabel}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-byla-muted">
                {model.payments.length ? "Nada nesta forma de pagamento." : "Nenhum recebimento fora da plataforma neste recorte."}
              </p>
            )}
          </article>
        ) : null}

        <div className="grid gap-3 md:grid-cols-3">
          {model.insights.map((card) => (
            <article className="rounded-2xl border border-byla-border p-4" key={card.title}>
              <h3 className="font-semibold">{card.title}</h3>
              <ul className="mt-3 grid gap-2 text-sm text-byla-muted">
                {card.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
      {stickySessions ? <SessionLinks fixed links={sessionLinks} /> : null}
    </section>
  );
}
