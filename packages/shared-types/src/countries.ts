import { COUNTRY_RECORDS } from "./countries.data.js";

/**
 * Regions used by the country catalog. North and South America stay separate
 * because the catalog groups them that way in the picker; "Americas" can be
 * composed by filtering both.
 */
export const CountryRegion = {
  AFRICA: "AFRICA",
  ANTARCTICA: "ANTARCTICA",
  ASIA: "ASIA",
  EUROPE: "EUROPE",
  NORTH_AMERICA: "NORTH_AMERICA",
  OCEANIA: "OCEANIA",
  SOUTH_AMERICA: "SOUTH_AMERICA",
} as const;
export type CountryRegion = (typeof CountryRegion)[keyof typeof CountryRegion];

export const COUNTRY_REGION_ORDER: readonly CountryRegion[] = [
  CountryRegion.AFRICA,
  CountryRegion.ASIA,
  CountryRegion.EUROPE,
  CountryRegion.NORTH_AMERICA,
  CountryRegion.SOUTH_AMERICA,
  CountryRegion.OCEANIA,
  CountryRegion.ANTARCTICA,
];

export const COUNTRY_REGION_LABELS: Readonly<Record<CountryRegion, string>> = {
  AFRICA: "Africa",
  ANTARCTICA: "Antarctica",
  ASIA: "Asia",
  EUROPE: "Europe",
  NORTH_AMERICA: "North America",
  OCEANIA: "Oceania",
  SOUTH_AMERICA: "South America",
};

export interface Country {
  /** ISO 3166-1 alpha-2 code, uppercase. */
  readonly code: string;
  readonly name: string;
  readonly region: CountryRegion;
  /** Alternate names used by search, e.g. "USA", "Britain". */
  readonly aliases: readonly string[];
  /** Web path of the 512×288 flag texture. */
  readonly flag: string;
  /** Native flag width/height ratio, used to size the marble's flag band. */
  readonly aspect: number;
}

/** Every catalog entry, sorted by English name. */
export const COUNTRIES: readonly Country[] = COUNTRY_RECORDS;

const BY_CODE = new Map<string, Country>(COUNTRIES.map((country) => [country.code, country]));

const BY_REGION = new Map<CountryRegion, Country[]>();
for (const country of COUNTRIES) {
  const bucket = BY_REGION.get(country.region);
  if (bucket) {
    bucket.push(country);
  } else {
    BY_REGION.set(country.region, [country]);
  }
}

/** Lowercase, diacritics-stripped text used for search comparisons. */
export function normalizeCountryText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const SEARCH_TEXT = new Map<string, string>(
  COUNTRIES.map((country) => [
    country.code,
    normalizeCountryText([country.name, country.code, ...country.aliases].join(" ")),
  ]),
);

/** True when the code is an uppercase ISO alpha-2 code present in the catalog. */
export function isCountryCode(code: string): boolean {
  return BY_CODE.has(code);
}

export function findCountry(code: string | null | undefined): Country | undefined {
  if (!code) {
    return undefined;
  }
  return BY_CODE.get(code.toUpperCase());
}

export function getCountry(code: string): Country {
  const country = findCountry(code);
  if (!country) {
    throw new Error(`Unknown country code "${code}"`);
  }
  return country;
}

export function listCountries(region?: CountryRegion | "ALL"): readonly Country[] {
  if (!region || region === "ALL") {
    return COUNTRIES;
  }
  return BY_REGION.get(region) ?? [];
}

/**
 * Case- and accent-insensitive AND search over names, aliases and codes.
 * An empty query returns the region's full list, so the picker can render
 * groups before the user types.
 */
export function searchCountries(query: string, region?: CountryRegion | "ALL"): readonly Country[] {
  const pool = region && region !== "ALL" ? listCountries(region) : COUNTRIES;
  const tokens = normalizeCountryText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return pool;
  }
  return pool.filter((country) => {
    const haystack = SEARCH_TEXT.get(country.code) ?? "";
    return tokens.every((token) => haystack.includes(token));
  });
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const sector = (hue % 360) / 60;
  const second = chroma * (1 - Math.abs((sector % 2) - 1));
  const offset = lightness - chroma / 2;

  let red = 0;
  let green = 0;
  let blue = 0;
  if (sector < 1) {
    red = chroma;
    green = second;
  } else if (sector < 2) {
    red = second;
    green = chroma;
  } else if (sector < 3) {
    green = chroma;
    blue = second;
  } else if (sector < 4) {
    green = second;
    blue = chroma;
  } else if (sector < 5) {
    red = second;
    blue = chroma;
  } else {
    red = chroma;
    blue = second;
  }

  const channel = (value: number): string =>
    Math.round((value + offset) * 255)
      .toString(16)
      .padStart(2, "0");

  return `#${channel(red)}${channel(green)}${channel(blue)}`;
}

/**
 * Deterministic starter colors for a country, used when a participant has no
 * explicit appearance yet. The same code always produces the same pair; the
 * user can override both colors in the designer.
 */
export function defaultMarbleColors(code: string): { primary: string; secondary: string } {
  const hash = fnv1a(code.toUpperCase());
  const hue = hash % 360;
  return {
    primary: hslToHex(hue, 0.62, 0.56),
    secondary: hslToHex((hue + 155) % 360, 0.48, 0.3),
  };
}
