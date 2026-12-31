import { Country, State } from "country-state-city";

export interface PostalSuggestion {
  countryCode: string;
  country: string;
  state: string;
  city: string;
  label: string;
}

export interface PostalLookupResult {
  found: boolean;
  suggestions: PostalSuggestion[];
}

function matchStateName(countryIso: string, rawState: string): string {
  const clean = rawState.trim();
  if (!clean) return "";
  const states = State.getStatesOfCountry(countryIso);
  const lower = clean.toLowerCase();
  const exact = states.find(
    (s) => s.name.toLowerCase() === lower || s.isoCode.toLowerCase() === lower,
  );
  if (exact) return exact.name;
  const partial = states.find(
    (s) => s.name.toLowerCase().includes(lower) || lower.includes(s.name.toLowerCase()),
  );
  return partial ? partial.name : clean;
}

/**
 * Country-aware postal/PIN code lookup with graceful fallback on timeout or errors.
 */
export async function lookupPostalCode(
  postalCodeRaw: string,
  countryCodeRaw?: string,
): Promise<PostalLookupResult> {
  const code = postalCodeRaw.trim();
  if (!code || code.length < 3 || code.length > 20) {
    return { found: false, suggestions: [] };
  }

  const countryIso = (countryCodeRaw || (/^\d{6}$/.test(code) ? "IN" : "US")).trim().toUpperCase();
  const countryObj = Country.getCountryByCode(countryIso);
  const countryName = countryObj?.name || (countryIso === "IN" ? "India" : countryIso);

  try {
    if (countryIso === "IN" && /^\d{6}$/.test(code)) {
      const resp = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(code)}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) return { found: false, suggestions: [] };
      const data = (await resp.json()) as Array<{
        Status?: string;
        PostOffice?: Array<{ Name?: string; District?: string; Block?: string; State?: string }>;
      }>;
      const entry = Array.isArray(data) ? data[0] : null;
      if (!entry || entry.Status !== "Success" || !Array.isArray(entry.PostOffice)) {
        return { found: false, suggestions: [] };
      }

      const seen = new Set<string>();
      const suggestions: PostalSuggestion[] = [];
      for (const po of entry.PostOffice) {
        const state = matchStateName("IN", po.State || "");
        const city = (po.District || po.Block || po.Name || "").trim();
        const locality = (po.Name || "").trim();
        if (!city && !state) continue;
        const key = `${state.toLowerCase()}|${city.toLowerCase()}|${locality.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        suggestions.push({
          countryCode: "IN",
          country: countryName,
          state,
          city: city || locality,
          label: locality && locality.toLowerCase() !== city.toLowerCase()
            ? `${locality}, ${city}, ${state}`
            : `${city}, ${state}`,
        });
      }
      return { found: suggestions.length > 0, suggestions: suggestions.slice(0, 12) };
    }

    const resp = await fetch(
      `https://api.zippopotam.us/${encodeURIComponent(countryIso.toLowerCase())}/${encodeURIComponent(code)}`,
      { signal: AbortSignal.timeout(4500) },
    );
    if (!resp.ok) return { found: false, suggestions: [] };
    const data = (await resp.json()) as {
      country?: string;
      places?: Array<{ "place name"?: string; state?: string }>;
    };
    if (!Array.isArray(data?.places) || data.places.length === 0) {
      return { found: false, suggestions: [] };
    }

    const seen = new Set<string>();
    const suggestions: PostalSuggestion[] = [];
    for (const place of data.places) {
      const city = (place["place name"] || "").trim();
      const state = matchStateName(countryIso, place.state || "");
      if (!city && !state) continue;
      const key = `${state.toLowerCase()}|${city.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push({
        countryCode: countryIso,
        country: countryName,
        state,
        city,
        label: [city, state, countryName].filter(Boolean).join(", "),
      });
    }
    return { found: suggestions.length > 0, suggestions: suggestions.slice(0, 12) };
  } catch {
    return { found: false, suggestions: [] };
  }
}
