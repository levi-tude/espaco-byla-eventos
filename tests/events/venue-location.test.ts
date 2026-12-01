import { describe, expect, it } from "vitest";

import { venueLocation } from "@/lib/events/venue-location";

const BYLA_ADDRESS = "Rua Manoel Suarez, 25 — Stella Maris, Salvador - BA";
const BYLA_MAP_QUERY = "Rua Manoel Suarez, 25, Stella Maris, Salvador - BA";
const BYLA_EMBED =
  "https://www.google.com/maps?q=Rua+Manoel+Suarez%2C+25%2C+Stella+Maris%2C+Salvador+-+BA&hl=pt-BR&z=16&output=embed";
const BYLA_MAPS =
  "https://www.google.com/maps/search/?api=1&query=Rua+Manoel+Suarez%2C+25%2C+Stella+Maris%2C+Salvador+-+BA";

const bylaExpected = {
  title: "Espaço Byla",
  address: BYLA_ADDRESS,
  mapQuery: BYLA_MAP_QUERY,
  embedUrl: BYLA_EMBED,
  mapsUrl: BYLA_MAPS,
};

describe("venueLocation", () => {
  it.each([
    "Espaço Byla",
    "ESPACO BYLA",
    "  espaço byla  ",
    "Espaço Byla — Stella Maris",
    "ACDH Eventos",
    "acdh",
  ])("reconhece o Espaço Byla em %j", (venue) => {
    expect(venueLocation(venue)).toEqual(bylaExpected);
  });

  it("usa o nome do local e monta o mapa quando o evento é em outro espaço", () => {
    const venue = "  Teatro Castro Alves  ";
    const query = "Teatro Castro Alves";
    const location = venueLocation(venue);
    expect(location).toMatchObject({
      title: query,
      address: null,
      mapQuery: query,
    });
    expect(location?.embedUrl).toBe(
      `https://www.google.com/maps?${new URLSearchParams({
        q: query,
        hl: "pt-BR",
        z: "16",
        output: "embed",
      }).toString()}`,
    );
    expect(location?.mapsUrl).toBe(
      `https://www.google.com/maps/search/?${new URLSearchParams({
        api: "1",
        query,
      }).toString()}`,
    );
  });

  it.each([null, undefined, "", "   "])("retorna nulo quando o local está vazio (%j)", (venue) => {
    expect(venueLocation(venue)).toBeNull();
  });
});
