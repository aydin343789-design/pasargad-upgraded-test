export type RelayRegion = 'ir' | 'edge' | 'mqtt' | 'bridge';

export interface RelayEndpoint {
  id: string;
  region: RelayRegion;
  url: string;
  enabled: boolean;
  priority: number;
  lastOkAt?: number;
  failCount?: number;
}

export function sortHealthyRelays(endpoints: RelayEndpoint[], now = Date.now()): RelayEndpoint[] {
  return endpoints
    .filter((endpoint) => endpoint.enabled && endpoint.url.trim())
    .sort((a, b) => {
      const aScore = a.priority - (a.lastOkAt && now - a.lastOkAt < 120_000 ? 10 : 0) + (a.failCount || 0);
      const bScore = b.priority - (b.lastOkAt && now - b.lastOkAt < 120_000 ? 10 : 0) + (b.failCount || 0);
      return aScore - bScore;
    });
}

export async function fetchWithRelayFailover(
  endpoints: RelayEndpoint[],
  pathWithQuery: string,
  init?: RequestInit,
  timeoutMs = 5000
): Promise<{ response: Response; endpoint: RelayEndpoint } | null> {
  for (const endpoint of sortHealthyRelays(endpoints)) {
    const base = endpoint.url.replace(/\/+$/, '');
    const target = `${base}${pathWithQuery.startsWith('/') ? '' : '/'}${pathWithQuery}`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(target, { ...init, signal: controller.signal });
      window.clearTimeout(timer);
      if (response.ok) {
        endpoint.lastOkAt = Date.now();
        endpoint.failCount = 0;
        return { response, endpoint };
      }
      endpoint.failCount = (endpoint.failCount || 0) + 1;
    } catch {
      window.clearTimeout(timer);
      endpoint.failCount = (endpoint.failCount || 0) + 1;
    }
  }
  return null;
}
