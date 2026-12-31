import { describe, expect, it } from "vitest";
import { buildLegacyGmapsPayload, mapLegacyGmapsResults } from "./gmaps";

describe("legacy GMaps scraper helpers", () => {
  it("builds a payload with defaults and optional areas", () => {
    expect(buildLegacyGmapsPayload({})).toEqual({ city: "Columbus, OH", keyword: "med spa", radius: 3000 });
    expect(
      buildLegacyGmapsPayload({ city: "Dublin, OH", keyword: "dental clinic", radius: 1500, areas: ["Dublin"] })
    ).toEqual({ city: "Dublin, OH", keyword: "dental clinic", radius: 1500, areas: ["Dublin"] });
  });

  it("maps raw Places results into deduped-ready raw records and candidates", () => {
    const { rawRecords, candidates } = mapLegacyGmapsResults(
      [
        {
          place_id: "place-1",
          name: "Grandview Dental Care",
          formatted_address: "1200 Grandview Ave, Columbus, OH 43212",
          international_phone_number: "+1 614-555-0100",
          geometry: { location: { lat: 39.98, lng: -83.04 } },
          rating: 4.8,
          user_ratings_total: 210,
          website: "https://grandviewdentalcare.com",
          fallback_data: { owner: { name: "Dr. Jane Doe", title: "Owner" } },
        },
      ],
      "dental clinic"
    );

    expect(rawRecords).toHaveLength(1);
    expect(rawRecords[0]!.sourceRef).toBe("place-1");
    expect(rawRecords[0]!.payload.searchKeyword).toBe("dental clinic");
    expect(candidates[0]).toMatchObject({
      name: "Grandview Dental Care",
      niche: "dental clinic",
      phone: "+1 614-555-0100",
      website: "https://grandviewdentalcare.com",
      city: "Columbus",
      state: "OH",
      zip: "43212",
      lat: 39.98,
      lng: -83.04,
    });
    expect(candidates[0]!.decisionMaker?.name).toBe("Dr. Jane Doe");
  });
});
