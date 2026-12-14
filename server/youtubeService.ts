import {
  isValidYoutubeVideoId,
  mapYoutubeApiStatusToSheetStatus,
} from '../src/lib/sheetSchema.js';
import type { SheetRowStatus } from '../src/types/automation.js';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

export interface YoutubeProjectCredentials {
  project: 1 | 2;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface YoutubeChannelSummary {
  project: 1 | 2;
  connected: boolean;
  channelId?: string;
  channelTitle?: string;
  customUrl?: string;
  subscriberCount?: string;
  videoCount?: string;
  error?: string;
}

function getProjectCredentials(project: 1 | 2): YoutubeProjectCredentials | null {
  const prefix = `YOUTUBE_CLIENT_${project}`;
  const clientId = process.env[`${prefix}_ID`]?.trim();
  const clientSecret = process.env[`${prefix}_SECRET`]?.trim();
  const refreshToken = process.env[`${prefix}_REFRESH_TOKEN`]?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    return null;
  }
  return { project, clientId, clientSecret, refreshToken };
}

export async function fetchYoutubeAccessToken(project: 1 | 2): Promise<string> {
  const creds = getProjectCredentials(project);
  if (!creds) {
    throw new Error(
      `YouTube Project ${project} credentials (YOUTUBE_CLIENT_${project}_ID, SECRET, REFRESH_TOKEN) are not set in server secrets.`
    );
  }

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  const data = (await res.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || `Failed to refresh YouTube Project ${project} OAuth token.`
    );
  }

  return data.access_token;
}

export async function fetchConnectedChannel(project: 1 | 2): Promise<YoutubeChannelSummary> {
  try {
    const accessToken = await fetchYoutubeAccessToken(project);
    const res = await fetch(
      `${YOUTUBE_API_BASE}/channels?part=snippet,statistics&mine=true`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      }
    );

    const payload = (await res.json()) as {
      items?: Array<{
        id: string;
        snippet?: { title?: string; customUrl?: string };
        statistics?: { subscriberCount?: string; videoCount?: string };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        project,
        connected: false,
        error: payload.error?.message || `YouTube API returned HTTP ${res.status}.`,
      };
    }

    const ch = payload.items?.[0];
    if (!ch) {
      return {
        project,
        connected: false,
        error: 'Authenticated Google account does not have an active YouTube channel.',
      };
    }

    return {
      project,
      connected: true,
      channelId: ch.id,
      channelTitle: ch.snippet?.title || 'Connected Channel',
      customUrl: ch.snippet?.customUrl,
      subscriberCount: ch.statistics?.subscriberCount,
      videoCount: ch.statistics?.videoCount,
    };
  } catch (err) {
    return {
      project,
      connected: false,
      error: err instanceof Error ? err.message : 'YouTube channel lookup failed.',
    };
  }
}

/**
 * Checks real YouTube Data API v3 statuses for an explicit list of YouTube video IDs
 * read from the user's Google Sheet. Costs only 1 quota unit per batch (up to 50 IDs).
 */
export async function checkYoutubeVideoStatuses(videoIds: string[]): Promise<{
  statuses: Record<string, SheetRowStatus>;
  checkedCount: number;
  usedProject: 1 | 2;
}> {
  const uniqueIds = Array.from(
    new Set(videoIds.map((id) => id.trim()).filter((id) => isValidYoutubeVideoId(id)))
  ).slice(0, 50);

  if (uniqueIds.length === 0) {
    return { statuses: {}, checkedCount: 0, usedProject: 1 };
  }

  let accessToken: string | null = null;
  let usedProject: 1 | 2 = 1;

  for (const proj of [1, 2] as const) {
    if (getProjectCredentials(proj)) {
      accessToken = await fetchYoutubeAccessToken(proj);
      usedProject = proj;
      break;
    }
  }

  if (!accessToken) {
    throw new Error(
      'No YouTube OAuth credentials configured in server secrets (YOUTUBE_CLIENT_1_* or YOUTUBE_CLIENT_2_*).'
    );
  }

  const params = new URLSearchParams({
    part: 'status',
    id: uniqueIds.join(','),
  });

  const res = await fetch(`${YOUTUBE_API_BASE}/videos?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });

  const payload = (await res.json()) as {
    items?: Array<{
      id: string;
      status?: {
        privacyStatus?: string;
        publishAt?: string;
        uploadStatus?: string;
      };
    }>;
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(payload.error?.message || `YouTube videos.list returned HTTP ${res.status}.`);
  }

  const statuses: Record<string, SheetRowStatus> = {};
  for (const item of payload.items ?? []) {
    if (item.id && item.status) {
      statuses[item.id] = mapYoutubeApiStatusToSheetStatus(item.status);
    }
  }

  return {
    statuses,
    checkedCount: Object.keys(statuses).length,
    usedProject,
  };
}
