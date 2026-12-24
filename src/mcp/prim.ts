/** Accès aux API PRIM propres au MCP : horaires estimés par ligne et géocodage d'adresses. */

const BASE = 'https://prim.iledefrance-mobilites.fr/marketplace';
const TIMEOUT_MS = 15_000;

const JOURNEYS_TTL_MS = 30_000;
const JOURNEYS_STALE_MS = 120_000;
const ADDRESS_TTL_MS = 3_600_000;
const MAX_CACHED_ADDRESSES = 200;
const ADDRESS_COUNT = 5;

/** GET authentifié sur une ressource PRIM. */
export type PrimRequest = (path: string) => Promise<Response>;

export function primRequest(apiKey: string | undefined): PrimRequest {
  return path => {
    if (!apiKey) return Promise.reject(new Error('PRIM_API_KEY manquante dans .env'));
    return fetch(`${BASE}${path}`, {
      headers: { apikey: apiKey, accept: '*/*' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  };
}

interface Value { value?: string }

export interface RawCall {
  StopPointRef?: Value;
  StopPointName?: Value[];
  Order?: number;
  AimedArrivalTime?: string;
  ExpectedArrivalTime?: string;
  ActualArrivalTime?: string;
  AimedDepartureTime?: string;
  ExpectedDepartureTime?: string;
  ActualDepartureTime?: string;
  ArrivalPlatformName?: Value;
  DeparturePlatformName?: Value;
  ArrivalStatus?: string;
  DepartureStatus?: string;
}

export interface RawJourney {
  RecordedAtTime?: string;
  VehicleJourneyName?: Value[];
  TrainNumbers?: { TrainNumberRef?: (string | Value)[] };
  JourneyNote?: Value[];
  OriginName?: Value[];
  DestinationName?: Value[];
  RecordedCalls?: { RecordedCall?: RawCall[] };
  EstimatedCalls?: { EstimatedCall?: RawCall[] };
}

export interface JourneySnapshot {
  journeys: RawJourney[];
  fetchedAt: number;
  /** Vrai si la source a échoué et que la réponse précédente est resservie. */
  stale: boolean;
}

/**
 * Horaires estimés d'une ligne. Cette API est limitée à 1 000 appels par jour : une réponse
 * vaut 30 s, les appels simultanés sont fusionnés et un échec n'est pas retenté avant 30 s.
 */
export function createJourneySource(request: PrimRequest, now: () => number = Date.now) {
  const cache = new Map<string, { journeys?: RawJourney[]; fetchedAt: number; failedAt?: number; error?: string }>();
  const pending = new Map<string, Promise<JourneySnapshot>>();

  async function refresh(lineId: string): Promise<JourneySnapshot> {
    const entry = cache.get(lineId) ?? { fetchedAt: 0 };
    cache.set(lineId, entry);
    try {
      const response = await request(`/estimated-timetable?LineRef=${encodeURIComponent(`STIF:Line::${lineId}:`)}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json() as any;
      const delivery = body?.Siri?.ServiceDelivery?.EstimatedTimetableDelivery?.[0];
      if (!delivery) throw new Error('réponse inattendue');
      entry.journeys = (delivery.EstimatedJourneyVersionFrame ?? [])
        .flatMap((frame: any) => frame.EstimatedVehicleJourney ?? []);
      entry.fetchedAt = now();
      delete entry.failedAt;
      return { journeys: entry.journeys!, fetchedAt: entry.fetchedAt, stale: false };
    } catch (err) {
      entry.failedAt = now();
      entry.error = (err as Error).message;
      console.error(`[MCP] Horaires estimés ${lineId} indisponibles : ${entry.error}`);
      return fallback(entry);
    }
  }

  function fallback(entry: { journeys?: RawJourney[]; fetchedAt: number; error?: string }): JourneySnapshot {
    if (entry.journeys && now() - entry.fetchedAt < JOURNEYS_STALE_MS) {
      return { journeys: entry.journeys, fetchedAt: entry.fetchedAt, stale: true };
    }
    throw new Error(entry.error ?? 'source indisponible');
  }

  return async function getJourneys(lineId: string): Promise<JourneySnapshot> {
    const entry = cache.get(lineId);
    if (entry?.failedAt !== undefined && now() - entry.failedAt < JOURNEYS_TTL_MS) return fallback(entry);
    if (entry?.journeys && now() - entry.fetchedAt < JOURNEYS_TTL_MS) {
      return { journeys: entry.journeys, fetchedAt: entry.fetchedAt, stale: false };
    }
    let call = pending.get(lineId);
    if (!call) {
      call = refresh(lineId).finally(() => pending.delete(lineId));
      pending.set(lineId, call);
    }
    return call;
  };
}

export interface Address {
  name: string;
  lat: number;
  lon: number;
}

/** Géocodage d'adresses. Une adresse est une donnée personnelle : cache en mémoire uniquement. */
export function createGeocoder(request: PrimRequest, now: () => number = Date.now) {
  const cache = new Map<string, { at: number; addresses: Address[] }>();

  return async function geocode(query: string): Promise<Address[]> {
    const key = query.trim().toLowerCase();
    const known = cache.get(key);
    if (known && now() - known.at < ADDRESS_TTL_MS) return known.addresses;

    const params = new URLSearchParams({ q: query, 'type[]': 'address', count: String(ADDRESS_COUNT) });
    const response = await request(`/v2/navitia/places?${params}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as any;
    const addresses: Address[] = (body?.places ?? []).flatMap((place: any) => {
      const lat = Number(place?.address?.coord?.lat);
      const lon = Number(place?.address?.coord?.lon);
      return place?.name && Number.isFinite(lat) && Number.isFinite(lon) ? [{ name: String(place.name), lat, lon }] : [];
    });

    cache.delete(key);
    cache.set(key, { at: now(), addresses });
    if (cache.size > MAX_CACHED_ADDRESSES) cache.delete(cache.keys().next().value!);
    return addresses;
  };
}
