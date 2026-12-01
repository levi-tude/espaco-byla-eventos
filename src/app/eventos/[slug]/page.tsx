import { CalendarDays, MapPin, Ticket } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";

import { PublicSiteHeader } from "@/components/brand/PublicSiteHeader";
import { EventEndedNotice } from "@/components/public/EventEndedNotice";
import { EventGallery } from "@/components/public/EventGallery";
import { MeiaEntradaInfo } from "@/components/public/MeiaEntradaInfo";
import { FeeNote } from "@/components/public/FeeNote";
import { SessionPicker } from "@/components/public/SessionPicker";
import { BackLink } from "@/components/ui/BackLink";
import { ButtonLink, buttonClasses } from "@/components/ui/Button";
import { CoverImage } from "@/components/ui/CoverImage";
import { Notice } from "@/components/ui/Notice";
import { StickyActionBar } from "@/components/ui/StickyActionBar";
import { eventDateFormatter, formatSessionDay, formatSessionLabel } from "@/lib/datetime";
import {
  NO_CATEGORY_LIMIT,
  type SalesState,
  salesState,
  salesStateMessages,
  toCheckoutAvailability,
  typeUnitsLeft,
} from "@/lib/domain/availability";
import {
  loadEventAvailability,
  loadEventSessions,
  loadSessionAvailability,
} from "@/lib/domain/event-availability";
import { pastEventDateLabel } from "@/lib/domain/past-events";
import { formatMoney } from "@/lib/domain/service-fee";
import {
  buyerVisibleSessions,
  pickBuyerSession,
  SALES_CLOSED_MESSAGE,
  sessionIsBuyable,
} from "@/lib/domain/sessions";
import { unitContentsLabel } from "@/lib/domain/ticket-types";
import { venueLocation } from "@/lib/events/venue-location";
import { loadEventGallery } from "@/lib/media/gallery";
import {
  SHARE_IMAGE_HEIGHT,
  SHARE_IMAGE_WIDTH,
  shareImageVersion,
} from "@/lib/media/share-image";
import { loadPublicEventProducer } from "@/lib/organizer/producer";
import { loadServiceFeePolicy } from "@/lib/payments/service-fee-policy";
import { shareMetadata } from "@/lib/share-metadata";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerClient } from "@/lib/supabase/server";

const dateFormatter = eventDateFormatter({
  dateStyle: "long",
  timeStyle: "short",
});

/** "Sábado, 10 de outubro e Domingo, 11 de outubro" (ou "de … a …" com mais dias). */
function daysLabel(startsAt: readonly string[]) {
  const days = [...new Map(startsAt.map((start) => [formatSessionDay(start), start])).keys()];
  if (days.length <= 1) return days[0] ?? "";
  if (days.length === 2) return `${days[0]} e ${days[1]}`;
  return `De ${days[0]} a ${days.at(-1)}`;
}

const PUBLIC_EVENT_COLUMNS =
  "id, slug, name, description, venue, starts_at, cover_image_url, sales_open" as const;

const loadPublicEvent = cache(async (slug: string) => {
  const supabase = await createServerClient();
  const { data: event } = await supabase
    .from("events")
    // Só colunas públicas: o anon não lê as colunas internas (moderação/auditoria).
    .select(PUBLIC_EVENT_COLUMNS)
    .eq("slug", slug)
    .maybeSingle();
  return { supabase, event };
});

export async function generateMetadata({
  params,
}: PageProps<"/eventos/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const { event } = await loadPublicEvent(slug);
  if (!event) return {};

  const title = `${event.name} | ACDH Eventos`;
  const description = [dateFormatter.format(new Date(event.starts_at)), event.venue]
    .filter(Boolean)
    .join(" · ");
  return {
    title,
    description,
    ...shareMetadata({
      title,
      description,
      path: `/eventos/${event.slug}`,
      image: event.cover_image_url
        ? {
            url: `/eventos/${event.slug}/previa?v=${shareImageVersion(event.cover_image_url)}`,
            width: SHARE_IMAGE_WIDTH,
            height: SHARE_IMAGE_HEIGHT,
            alt: `Capa de ${event.name}`,
          }
        : undefined,
    }),
  };
}

export default async function EventoPublicoPage({
  params,
  searchParams,
}: PageProps<"/eventos/[slug]">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const { supabase, event } = await loadPublicEvent(slug);

  if (!event) notFound();

  const admin = createAdminClient();
  const [gallery, { data: ticketTypes }, summary, feePolicy, { data: pastFlag }, producer] =
    await Promise.all([
      loadEventGallery(supabase, event.id),
      supabase
        .from("ticket_types")
        .select("id, name, kind, price_cents, people_per_unit, unlock_code_hash")
        .eq("event_id", event.id)
        .neq("kind", "cortesia")
        .is("archived_at", null)
        .eq("active", true)
        .is("unlock_code_hash", null)
        .order("sort_order")
        .order("id"),
      loadEventSessions(admin, event.id),
      loadServiceFeePolicy(admin),
      supabase.rpc("event_is_past", { p_event_id: event.id }),
      loadPublicEventProducer(supabase, event.id),
    ]);
  // Evento que já aconteceu: só vitrine, sem sessões à venda, preços ou compra.
  const ended = pastFlag === true;

  const visible = summary && !ended ? buyerVisibleSessions(summary.sessions) : [];
  const multi = visible.length > 1;
  const selected = pickBuyerSession(visible, query.sessao);
  // Sem o resumo das sessões (falha na consulta), vale o comportamento antigo:
  // o banco usa a sessão única e recusa se houver mais de uma.
  const availability = ended
    ? null
    : selected
      ? await loadSessionAvailability(admin, selected.id)
      : summary
        ? null
        : await loadEventAvailability(admin, event);

  const sessionTypes = new Map(
    (availability?.types ?? []).map((type) => [type.ticketTypeId, type]),
  );
  const offeredTypes = (ticketTypes ?? []).flatMap((type) => {
    if (!selected) return summary ? [] : [{ ...type, remainingUnits: null as number | null }];
    const current = sessionTypes.get(type.id);
    if (!current || current.onSale === false || !current.priceCents) return [];
    return [{ ...type, price_cents: current.priceCents, remainingUnits: current.remainingUnits }];
  });

  let state: SalesState;
  if (selected) {
    state = salesState(event.sales_open && selected.salesOpen, availability);
  } else if (summary) {
    state = visible.some(sessionIsBuyable)
      ? "open"
      : visible.length && visible.every((session) => session.soldOut)
        ? "sold_out"
        : "closed";
  } else {
    state = salesState(event.sales_open, availability);
  }
  const blockedText =
    state === "open"
      ? null
      : state === "closed" && multi && selected
        ? SALES_CLOSED_MESSAGE
        : salesStateMessages[state];

  const categoryRemaining = availability
    ? toCheckoutAvailability(availability).categoryRemaining
    : NO_CATEGORY_LIMIT;
  const soldOutTypes = new Set(
    offeredTypes
      .filter(
        (type) =>
          typeUnitsLeft(
            {
              kind: type.kind,
              peoplePerUnit: type.people_per_unit,
              remainingUnits: type.remainingUnits,
            },
            categoryRemaining,
          ) === 0,
      )
      .map((type) => type.id),
  );
  const choosing = multi && !selected;
  const checkoutHref = selected
    ? `/eventos/${event.slug}/checkout?sessao=${selected.id}`
    : `/eventos/${event.slug}/checkout`;
  const buyablePrices = offeredTypes
    .filter((type) => !soldOutTypes.has(type.id))
    .map((type) => type.price_cents);
  const lowestPriceCents = choosing
    ? (summary?.minPriceCents ?? null)
    : buyablePrices.length
      ? Math.min(...buyablePrices)
      : null;
  const showBuy = !ended && state === "open";
  const selectedLabel = selected
    ? formatSessionLabel(selected.name, selected.startsAt, selected.endsAt)
    : "";
  const endedLabel = ended
    ? pastEventDateLabel(
        summary
          ? summary.sessions
              .filter((session) => session.status === "ativa")
              .map((session) => session.startsAt)
          : [event.starts_at],
      )
    : "";
  const whenText = ended
    ? endedLabel || dateFormatter.format(new Date(event.starts_at))
    : multi
      ? daysLabel(visible.map((session) => session.startsAt))
      : dateFormatter.format(new Date(visible[0]?.startsAt ?? event.starts_at));
  const location = venueLocation(event.venue);

  return (
    <main
      className={`relative flex min-h-full flex-1 flex-col ${
        showBuy ? "pb-32 lg:pb-16" : "pb-16"
      }`}
    >
      <PublicSiteHeader />

      <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-2 sm:px-6 sm:pt-4">
        <BackLink href="/">Ver programação</BackLink>

        <div className="mt-2 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-x-10">
          <div className="min-w-0 lg:col-start-1">
            <div className="-mx-4 overflow-hidden sm:mx-0 sm:rounded-2xl sm:border sm:border-byla-border">
              <CoverImage alt={`Capa de ${event.name}`} priority src={event.cover_image_url} />
            </div>

            <header className="mt-5 sm:mt-6">
              <p className="flex items-start gap-2 text-base font-semibold text-byla-accent-text">
                <CalendarDays aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
                {whenText}
                {multi ? ` · ${visible.length} sessões` : ""}
              </p>
              <h1 className="mt-2 font-display text-4xl tracking-wide text-foreground sm:text-5xl">
                {event.name}
              </h1>
              <p className="mt-2 flex items-start gap-2 text-base text-foreground sm:text-lg">
                <MapPin aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-byla-accent-text" />
                {event.venue}
              </p>
              {producer ? (
                <p className="mt-1 pl-7 text-base text-byla-muted">Produção: {producer}</p>
              ) : null}
            </header>
          </div>

          <aside
            aria-labelledby={ended ? "encerrado-titulo" : "ingressos-titulo"}
            className="mt-6 rounded-2xl border border-byla-border bg-byla-surface p-5 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:self-start lg:shadow-xl lg:shadow-black/10"
          >
            {ended ? (
              <EventEndedNotice whenLabel={endedLabel} />
            ) : (
              <>
                <h2
                  className="flex items-center gap-2 text-lg font-semibold text-foreground"
                  id="ingressos-titulo"
                >
                  <Ticket aria-hidden className="h-5 w-5 text-byla-accent-text" />
                  Ingressos
                </h2>

                {multi ? (
                  <SessionPicker
                    feePolicy={feePolicy}
                    selectedId={selected?.id ?? null}
                    sessions={visible}
                    slug={event.slug}
                  />
                ) : null}

                {choosing ? (
                  <p className="mt-4 text-base text-byla-muted">
                    Escolha uma sessão para ver os ingressos e os preços.
                  </p>
                ) : (
                  <>
                    {multi && selected ? (
                      <p className="mt-5 text-sm font-semibold uppercase tracking-wide text-byla-accent-text">
                        {selectedLabel}
                      </p>
                    ) : null}
                    {offeredTypes.length ? (
                      <dl className={multi ? "mt-1 divide-y divide-byla-border" : "mt-3 divide-y divide-byla-border"}>
                        {offeredTypes.map((ticketType) => (
                          <div
                            className="flex items-center justify-between gap-4 py-3"
                            key={ticketType.id}
                          >
                            <dt className="text-base text-foreground">
                              {ticketType.name}
                              {ticketType.people_per_unit > 1 ? (
                                <span className="block text-sm text-byla-muted">
                                  {unitContentsLabel(ticketType.people_per_unit, ticketType.kind)}
                                </span>
                              ) : null}
                            </dt>
                            <dd
                              className={
                                soldOutTypes.has(ticketType.id)
                                  ? "text-right text-base font-semibold text-byla-muted"
                                  : "text-right text-lg font-semibold text-foreground"
                              }
                            >
                              {soldOutTypes.has(ticketType.id) ? (
                                "Esgotado"
                              ) : (
                                <>
                                  {formatMoney(ticketType.price_cents)}
                                  <FeeNote priceCents={ticketType.price_cents} policy={feePolicy} />
                                </>
                              )}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    ) : (
                      <p className="mt-3 text-base text-byla-muted">Valores indisponíveis.</p>
                    )}
                  </>
                )}

                {state === "open" ? (
                  choosing ? null : (
                    <div className="mt-4 hidden lg:block">
                      <ButtonLink fullWidth href={checkoutHref} size="lg">
                        Comprar ingresso
                      </ButtonLink>
                    </div>
                  )
                ) : (
                  <Notice className="mt-4" live={false} tone={state === "held" ? "warning" : "neutral"}>
                    {blockedText}
                  </Notice>
                )}
              </>
            )}
          </aside>

          <div className="min-w-0 lg:col-start-1">
            {event.description ? (
              <section className="mt-8">
                <h2 className="text-lg font-semibold text-foreground">Sobre o evento</h2>
                <p className="mt-3 whitespace-pre-line text-base leading-7 text-byla-muted">
                  {event.description}
                </p>
              </section>
            ) : null}
            <MeiaEntradaInfo />
            <EventGallery eventName={event.name} images={gallery} />
            {location ? (
              <section
                aria-labelledby="localizacao-titulo"
                className="mt-8 rounded-2xl border border-byla-border bg-byla-surface p-5 sm:p-6"
              >
                <h2
                  className="flex items-center gap-2 text-lg font-semibold text-foreground"
                  id="localizacao-titulo"
                >
                  <MapPin aria-hidden className="h-5 w-5 text-byla-accent-text" />
                  Localização
                </h2>
                <p className="mt-3 text-base font-semibold text-foreground">{location.title}</p>
                {location.address ? (
                  <p className="mt-1 text-base leading-7 text-byla-muted">{location.address}</p>
                ) : null}
                <div className="mt-4 overflow-hidden rounded-xl border border-byla-border">
                  <iframe
                    className="h-64 w-full border-0 sm:h-72"
                    loading="lazy"
                    referrerPolicy="no-referrer-when-downgrade"
                    src={location.embedUrl}
                    title={`Mapa de localização: ${location.title}`}
                  />
                </div>
                <a
                  className={buttonClasses({ variant: "secondary", className: "mt-4" })}
                  href={location.mapsUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Abrir no Google Maps
                </a>
              </section>
            ) : null}
          </div>
        </div>
      </div>

      {showBuy ? (
        <StickyActionBar hideFrom="lg">
          {lowestPriceCents !== null ? (
            <div className="min-w-0 shrink-0">
              {multi && selected ? (
                <p className="line-clamp-2 max-w-[10rem] text-sm font-medium leading-snug text-foreground">
                  {selectedLabel}
                </p>
              ) : null}
              <p className="text-sm text-byla-muted">A partir de</p>
              <p className="text-lg font-semibold leading-tight text-foreground">
                {formatMoney(lowestPriceCents)}
              </p>
              <FeeNote className="text-xs" priceCents={lowestPriceCents} policy={feePolicy} />
            </div>
          ) : null}
          {choosing ? (
            <ButtonLink className="flex-1" href="#sessoes" size="lg">
              Escolher sessão
            </ButtonLink>
          ) : (
            <ButtonLink className="flex-1" href={checkoutHref} size="lg">
              Comprar ingresso
            </ButtonLink>
          )}
        </StickyActionBar>
      ) : null}
    </main>
  );
}
