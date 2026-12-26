// Airport coordinates and names from OurAirports (public domain). Markets are
// a snapshot of Frontier's public booking airport selector.
import data from './airport-data.json';

export interface Airport {
  code: string;
  city: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  aliases: string;
}

const airports = Object.entries(data.airports).map(([code, row]): Airport => ({
  code, city: String(row[0]), name: String(row[1]), country: String(row[2]),
  lat: Number(row[3]), lon: Number(row[4]), aliases: String(row[5]),
}));
export const airportsByCode = new Map(airports.map((airport) => [airport.code, airport]));
export const frontierMarkets: Readonly<Record<string, string[]>> = data.markets;

function fold(value: string) {
  return value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
}

export function findAirports(value: string, preferred: readonly string[] = []): Airport[] {
  const query = fold(value);
  const scores = airports.map((airport) => {
    const code = airport.code.toLowerCase();
    const city = fold(airport.city);
    const name = fold(airport.name);
    const aliases = fold(airport.aliases);
    const market = preferred.includes(airport.code) ? 1 : 0;
    const score = !query ? market : code === query ? 12 : city === query ? 10
      : code.startsWith(query) || city.startsWith(query) || aliases.startsWith(query) ? 8
      : name.includes(query) || aliases.includes(query) || city.includes(query) ? 4 : 0;
    return { airport, score: score ? score + market : 0 };
  });
  return scores.filter(({ score }) => !query || score > 0)
    .sort((a, b) => b.score - a.score || a.airport.city.localeCompare(b.airport.city))
    .slice(0, 8).map(({ airport }) => airport);
}

export function matchAirport(value: string): Airport | undefined {
  const query = fold(value);
  if (!query) return;
  const exact = airportsByCode.get(value.trim().toUpperCase());
  if (exact) return exact;
  const matches = airports.filter((airport) =>
    fold(airport.city) === query || fold(airport.name) === query || fold(airport.aliases).split('|').includes(query));
  return matches.length === 1 ? matches[0] : undefined;
}

const us = new Set(['US', 'PR', 'VI', 'GU', 'MP', 'AS']);
export function isInternational(origin: string, destination: string) {
  const from = airportsByCode.get(origin)?.country;
  const to = airportsByCode.get(destination)?.country;
  return from && to ? from !== to && !(us.has(from) && us.has(to)) : undefined;
}

// Regions for narrowing an "anywhere" scan, from each airport's country.
export const REGIONS = ['United States', 'Mexico', 'Caribbean', 'Central America', 'South America'] as const;
export type Region = typeof REGIONS[number];
const regionOf: Record<string, Region> = {
  US: 'United States', MX: 'Mexico',
  PR: 'Caribbean', VI: 'Caribbean', DO: 'Caribbean', JM: 'Caribbean', BS: 'Caribbean', TC: 'Caribbean', KY: 'Caribbean', AW: 'Caribbean',
  CW: 'Caribbean', SX: 'Caribbean', HT: 'Caribbean', CU: 'Caribbean', BB: 'Caribbean', LC: 'Caribbean', TT: 'Caribbean', AG: 'Caribbean', BQ: 'Caribbean',
  GT: 'Central America', SV: 'Central America', HN: 'Central America', NI: 'Central America', CR: 'Central America', PA: 'Central America', BZ: 'Central America',
  CO: 'South America', EC: 'South America', PE: 'South America', VE: 'South America', BR: 'South America', AR: 'South America', CL: 'South America',
};
export function airportRegion(code: string): Region | undefined {
  const country = airportsByCode.get(code)?.country;
  return country ? regionOf[country] : undefined;
}
