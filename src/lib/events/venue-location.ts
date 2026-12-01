export type VenueLocation = {
  title: string;
  address: string | null;
  mapQuery: string;
  embedUrl: string;
  mapsUrl: string;
};

const BYLA_TITLE = "Espaço Byla";
const BYLA_ADDRESS = "Rua Manoel Suarez, 25 — Stella Maris, Salvador - BA";
const BYLA_MAP_QUERY = "Rua Manoel Suarez, 25, Stella Maris, Salvador - BA";

function isEspacoByla(venue: string) {
  const normalized = venue.toLowerCase();
  return normalized.includes("byla") || normalized.includes("acdh");
}

function mapsUrls(query: string) {
  const embed = new URLSearchParams({
    q: query,
    hl: "pt-BR",
    z: "16",
    output: "embed",
  });
  const search = new URLSearchParams({
    api: "1",
    query,
  });
  return {
    embedUrl: `https://www.google.com/maps?${embed.toString()}`,
    mapsUrl: `https://www.google.com/maps/search/?${search.toString()}`,
  };
}

/** Monta título, endereço e links do mapa a partir do local cadastrado no evento. */
export function venueLocation(venue: string | null | undefined): VenueLocation | null {
  const trimmed = venue?.trim();
  if (!trimmed) return null;

  if (isEspacoByla(trimmed)) {
    return {
      title: BYLA_TITLE,
      address: BYLA_ADDRESS,
      mapQuery: BYLA_MAP_QUERY,
      ...mapsUrls(BYLA_MAP_QUERY),
    };
  }

  return {
    title: trimmed,
    address: null,
    mapQuery: trimmed,
    ...mapsUrls(trimmed),
  };
}
