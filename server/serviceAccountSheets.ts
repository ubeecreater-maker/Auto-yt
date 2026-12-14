import crypto from 'node:crypto';
import type { ConnectedSheetInfo, SheetVideoRow } from '../src/types/automation.js';
import { extractSpreadsheetId, parseSheetValuesToRows } from '../src/lib/sheetSchema.js';

interface ServiceAccountJson {
  client_email?: string;
  private_key?: string;
  token_uri?: string;
}

const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

let cachedSaToken: { token: string; expiresAt: number } | null = null;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function parseServiceAccountFromEnv(): ServiceAccountJson | null {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw || raw.length < 20) return null;
  try {
    const parsed = JSON.parse(raw) as ServiceAccountJson;
    if (!parsed.client_email || !parsed.private_key) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function getServiceAccountAccessToken(): Promise<string> {
  if (cachedSaToken && Date.now() < cachedSaToken.expiresAt - 60_000) {
    return cachedSaToken.token;
  }

  const sa = parseServiceAccountFromEnv();
  if (!sa || !sa.client_email || !sa.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not configured in server environment variables.');
  }

  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: SHEETS_READONLY_SCOPE,
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    })
  );

  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${signingInput}.${signature}`;

  const tokenRes = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  const data = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };

  if (!tokenRes.ok || !data.access_token) {
    throw new Error(
      data.error_description || data.error || `Service Account token exchange failed (HTTP ${tokenRes.status}).`
    );
  }

  cachedSaToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3500) * 1000,
  };
  return data.access_token;
}

export async function readSpreadsheetWithServiceAccount(
  spreadsheetIdOrUrl: string,
  preferredTab?: string
): Promise<{ sheetInfo: ConnectedSheetInfo; rows: SheetVideoRow[] }> {
  const spreadsheetId = extractSpreadsheetId(spreadsheetIdOrUrl);
  if (!spreadsheetId) {
    throw new Error('Invalid Google Spreadsheet ID.');
  }

  const accessToken = await getServiceAccountAccessToken();

  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!metaRes.ok) {
    const errText = await metaRes.text().catch(() => '');
    throw new Error(`Google Sheets metadata error (HTTP ${metaRes.status}): ${errText.slice(0, 180)}`);
  }

  const metaJson = (await metaRes.json()) as {
    spreadsheetId?: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  };

  const availableTabs = (metaJson.sheets ?? [])
    .map((s) => s.properties?.title || '')
    .filter(Boolean);
  const selectedTab =
    (preferredTab && availableTabs.includes(preferredTab) ? preferredTab : null) ||
    availableTabs.find((t) => t.toLowerCase() === 'videoqueue') ||
    availableTabs[0] ||
    'VideoQueue';

  const escapedTab = selectedTab.replace(/'/g, "''");
  const range = encodeURIComponent(`'${escapedTab}'!A1:L500`);
  const valuesRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!valuesRes.ok) {
    const errText = await valuesRes.text().catch(() => '');
    throw new Error(`Google Sheets rows error (HTTP ${valuesRes.status}): ${errText.slice(0, 180)}`);
  }

  const valuesJson = (await valuesRes.json()) as { values?: string[][] };
  const rows = parseSheetValuesToRows(valuesJson.values ?? []);
  const resolvedId = metaJson.spreadsheetId || spreadsheetId;

  return {
    sheetInfo: {
      spreadsheetId: resolvedId,
      spreadsheetTitle: metaJson.properties?.title || 'Connected Google Sheet',
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(resolvedId)}/edit`,
      selectedTab,
      availableTabs: availableTabs.length > 0 ? availableTabs : [selectedTab],
      lastSyncedAt: new Date().toISOString(),
    },
    rows,
  };
}
