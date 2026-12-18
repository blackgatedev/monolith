export interface FlightQuery {
  origin: string;
  destination: string;
  date: string;
}

export interface Fare {
  id: string;
  /** Departure date (yyyy-mm-dd) of the search this fare came from. */
  date?: string;
  kind?: 'gowild' | 'standard';
  departure: string;
  arrival: string;
  arrivalOffset?: number;
  path?: string[];
  duration: string;
  stops: string;
  price: number | null;
  seats: number | null;
}

export interface FareBoard {
  query: FlightQuery;
  fares: Fare[];
  capturedAt: number;
  source: 'Frontier' | 'Imported page' | 'Monolith cache' | 'Monolith server';
}

const bookingPage = 'https://booking.flyfrontier.com/Flight/InternalSelect';
export function bookingUrl(query: FlightQuery): string {
  const departure = new Intl.DateTimeFormat('en-US', { month: 'short', day: '2-digit', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(query.date + 'T00:00:00Z'));
  const url = new URL(bookingPage);
  url.search = new URLSearchParams({
    o1: query.origin, d1: query.destination, dd1: departure, ADT: '1', mon: 'true', promo: '',
  }).toString();
  return url.href;
}

export function localDate(days = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

// Frontier reports seats as text such as "3 Seats Left!", or null when plenty remain.
const seatsLeft = (value: unknown) => typeof value === 'number' ? value
  : Number(String(value ?? '').match(/\d+/)?.[0]) || null;

const label = (value: unknown) => typeof value === 'string' ? value.slice(0, 80) : '';

function amount(value: unknown): number | null {
  if (typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

const entities: Record<string, string> = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return entities[name.toLowerCase()] ?? match;
  });
}

function flightData(json: string): Record<string, unknown> | undefined {
  try {
    const data = record(JSON.parse(json));
    const nested = record(data?.flightData);
    if (nested && Array.isArray(nested.journeys)) return nested;
    if (data && Array.isArray(data.journeys)) return data;
  } catch {
    // Other page scripts can mention journeys without containing flight data.
  }
}

// Frontier's results page embeds its fares as HTML-entity-encoded JSON in a script:
//   FlightData = '{&quot;journeys&quot;:[...]}';
// Read only that text so a page can never run scripts or load resources. `otpData`
// is a JSON string nested inside the JSON that decoding breaks, so it is dropped.
function bookingData(html: string): Record<string, unknown> | undefined {
  for (const [, encoded = ''] of html.matchAll(/FlightData\s*=\s*'([\s\S]*?)';/g)) {
    const raw = decodeEntities(encoded);
    const stripped = decodeEntities(encoded.replace(/&quot;otpData&quot;:&quot;[\s\S]*?\}\]&quot;/g, '&quot;otpData&quot;:null'));
    const data = flightData(raw) ?? flightData(stripped);
    if (data) return data;
  }
  // Older pages passed the object to nca.createObject("flightSelectSearch", {...}).
  for (const [, body = ''] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    if (!body.includes('journeys')) continue;
    for (const [, json = ''] of body.matchAll(/nca\.createObject\(\s*"flightSelectSearch"\s*,\s*(\{[\s\S]*?\})\s*\);\s*\}/g)) {
      const data = flightData(json);
      if (data) return data;
    }
  }
}

export function parseFares(html: string, query: FlightQuery): Fare[] {
  const data = bookingData(html);
  if (!data) throw new Error('Frontier returned a page without readable flight data. Try again or import a saved results page.');
  const journeys = data.journeys as unknown[];
  if (journeys.length === 0) return [];
  const journey = record(journeys[0]);
  // A day with nothing left to sell (e.g. today, late evening) comes back as flights: null.
  if (journey && journey.flights == null) return [];
  if (!journey || !Array.isArray(journey.flights)) {
    throw new Error('The booking page has no flight list for this search.');
  }
  const from = label(journey.departureStation);
  const to = label(journey.arrivalStation);
  const day = label(journey.departureDate).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if ((from && from !== query.origin) || (to && to !== query.destination) || (day && day !== query.date)) {
    throw new Error('Match the airports and departure date to the booking page.');
  }
  const flights = journey.flights.map(record);
  if (flights.length && flights.every((flight) => typeof flight?.isGoWildFareEnabled !== 'boolean')) {
    throw new Error('Frontier returned flight results in an unrecognized format.');
  }
  const fares: Fare[] = [];
  for (const [index, flight] of flights.entries()) {
    if (!flight || typeof flight.isGoWildFareEnabled !== 'boolean') continue;
    // Unavailable pass fares keep the flag but carry goWildFare -1 and an empty fare key.
    const goWild = flight.isGoWildFareEnabled === true && (amount(flight.goWildFare) ?? 0) > 0
      && (flight.goWildFareKey === undefined || !!label(flight.goWildFareKey));
    const standardFare = amount(flight.basicStandardFare) ?? amount(flight.standardFare);
    if (!goWild && (standardFare == null || standardFare === 0)) continue;
    const legs = Array.isArray(flight.legs) ? flight.legs.map(record) : [];
    const first = legs[0];
    const last = legs.at(-1);
    const reportedDate = label(first?.departureDate).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if (reportedDate && reportedDate !== query.date) {
      throw new Error('The results are for a different date. Match the departure date to the booking page.');
    }
    const arrivalDay = label(last?.arrivalDate).match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const arrivalOffset = arrivalDay ? (Date.parse(arrivalDay) - Date.parse(query.date)) / 86_400_000 : 0;
    const path = [query.origin, ...legs.slice(0, -1).map((leg) => label(leg?.arrivalStation)).filter(Boolean), query.destination];
    fares.push({
      id: (label(flight.flightKey) || `${index}:${label(first?.departureDate)}`) + '@' + query.date,
      date: query.date,
      kind: goWild ? 'gowild' : 'standard',
      departure: label(first?.departureDateFormatted) || label(first?.departureDate).slice(11, 16),
      arrival: label(last?.arrivalDateFormatted) || label(last?.arrivalDate).slice(11, 16),
      arrivalOffset,
      path,
      duration: label(flight.duration),
      stops: label(flight.stopsText),
      price: goWild ? amount(flight.goWildFare) : standardFare,
      seats: goWild ? seatsLeft(flight.goWildFareSeatsRemaining) : null,
    });
  }
  return fares;
}
