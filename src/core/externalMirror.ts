import { fetchWithRelayFailover, type RelayEndpoint } from './relayRegistry';
import type { ExternalFeedPost, ExternalFeedSource } from './pasargadAgent';

export interface MirrorApiResponse {
  ok: boolean;
  source?: {
    platform: string;
    handle: string;
    title: string;
    cached?: boolean;
    stale?: boolean;
    fetchedAt?: number;
    degradedReason?: string;
  };
  posts?: ExternalFeedPost[];
  error?: string;
  detail?: string;
}

const mirrorCache = new Map<string, MirrorApiResponse>();

export async function fetchMirrorSource(
  source: ExternalFeedSource,
  endpoints: RelayEndpoint[] = (source.relayEndpoints || []).map((url, index) => ({
    id: `${source.id}-${index}`,
    region: 'bridge',
    url,
    enabled: true,
    priority: index,
  })),
): Promise<MirrorApiResponse> {
  const key = `${source.platform}:${source.handle.toLowerCase()}`;
  const cached = mirrorCache.get(key);
  const query = new URLSearchParams({ platform: source.platform, handle: source.handle });
  const result = await fetchWithRelayFailover(endpoints, `/api/v1/mirror?${query.toString()}`);
  if (result) {
    const body = await result.response.json() as MirrorApiResponse;
    if (body.ok) {
      const normalized: MirrorApiResponse = {
        ...body,
        posts: (body.posts || []).map((post) => ({ ...post, platform: post.platform || source.platform })),
      };
      mirrorCache.set(key, normalized);
      return normalized;
    }
  }
  if (cached?.ok) return { ...cached, source: { ...cached.source!, cached: true, stale: true } };
  return { ok: false, error: 'mirror_unavailable' };
}
