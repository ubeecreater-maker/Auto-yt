import type { ConnectedSheetInfo, SheetRowStatus, SheetVideoRow, SheetVideoRowInput } from '../types/automation';
import { parseSheetValuesToRows, rowToSheetValues, SHEET_HEADERS } from './sheetSchema';

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export class GoogleSheetsAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleSheetsAuthError';
  }
}

async function sheetsFetch<T>(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    throw new GoogleSheetsAuthError(
      'Your Google Sheets session expired. Please sign in with Google again.'
    );
  }

  const data = (await res.json()) as T & { error?: { message?: string; status?: string } };
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `Google Sheets API error (HTTP ${res.status}).`
    );
  }

  return data;
}

function escapeTabNameForRange(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

/**
 * Fetches real spreadsheet title and all tab names dynamically (never hardcodes "Sheet1").
 */
export async function fetchSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string
): Promise<ConnectedSheetInfo> {
  const fields = 'spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title';
  const data = await sheetsFetch<{
    spreadsheetId: string;
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(fields)}`,
    accessToken
  );

  const tabs = (data.sheets ?? [])
    .map((s) => s.properties?.title)
    .filter((t): t is string => Boolean(t && t.trim().length > 0));

  return {
    spreadsheetId: data.spreadsheetId,
    spreadsheetTitle: data.properties?.title || 'Untitled Spreadsheet',
    spreadsheetUrl:
      data.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.spreadsheetId)}/edit`,
    selectedTab: tabs[0] || 'VideoQueue',
    availableTabs: tabs,
    lastSyncedAt: new Date().toISOString(),
  };
}

/**
 * Creates a brand-new formatted Google Sheet with the 12 standardized columns
 * ready for nightly Gemini Scheduled Tasks and the YouTube Uploader worker.
 */
export async function createAutomationSpreadsheet(
  accessToken: string,
  title: string
): Promise<ConnectedSheetInfo> {
  const cleanTitle = title.trim() || 'KathaFlow YouTube Automation Queue';
  const tabName = 'VideoQueue';

  const created = await sheetsFetch<{
    spreadsheetId: string;
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  }>(SHEETS_API_BASE, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        title: cleanTitle,
        timeZone: 'Asia/Kolkata',
      },
      sheets: [
        {
          properties: {
            title: tabName,
            gridProperties: {
              frozenRowCount: 1,
              columnCount: SHEET_HEADERS.length,
            },
          },
        },
      ],
    }),
  });

  const spreadsheetId = created.spreadsheetId;
  const sheetId = created.sheets?.[0]?.properties?.sheetId ?? 0;

  // Write the 12 header cells into Row 1
  const headerRange = `${escapeTabNameForRange(tabName)}!A1:L1`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(headerRange)}?valueInputOption=USER_ENTERED`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        values: [[...SHEET_HEADERS]],
      }),
    }
  );

  // Format header row bold with dark background for instant readability
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: 0,
                endRowIndex: 1,
                startColumnIndex: 0,
                endColumnIndex: SHEET_HEADERS.length,
              },
              cell: {
                userEnteredFormat: {
                  backgroundColor: { red: 0.09, green: 0.09, blue: 0.12 },
                  textFormat: {
                    foregroundColor: { red: 0.96, green: 0.96, blue: 0.98 },
                    bold: true,
                    fontSize: 10,
                  },
                },
              },
              fields: 'userEnteredFormat(backgroundColor,textFormat)',
            },
          },
        ],
      }),
    }
  );

  return {
    spreadsheetId,
    spreadsheetTitle: created.properties?.title || cleanTitle,
    spreadsheetUrl:
      created.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`,
    selectedTab: tabName,
    availableTabs: [tabName],
    lastSyncedAt: new Date().toISOString(),
  };
}

/**
 * Reads all real video rows from the selected tab in the connected Google Sheet.
 */
export async function fetchSheetRows(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<SheetVideoRow[]> {
  const range = `${escapeTabNameForRange(tabName)}!A1:L500`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    accessToken
  );

  return parseSheetValuesToRows(data.values);
}

/**
 * Ensures row 1 has the 12 required headers if a user connects an empty sheet tab.
 */
export async function initializeHeadersIfEmpty(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<boolean> {
  const range = `${escapeTabNameForRange(tabName)}!A1:L1`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    accessToken
  );
  const firstRow = data.values?.[0] ?? [];
  const hasHeaders = firstRow.some((c) => String(c ?? '').trim().length > 0);
  if (hasHeaders) return false;

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [[...SHEET_HEADERS]] }),
    }
  );
  return true;
}

export async function appendSheetRow(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  row: SheetVideoRowInput
): Promise<void> {
  const range = `${escapeTabNameForRange(tabName)}!A:L`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        values: [rowToSheetValues(row)],
      }),
    }
  );
}

export async function updateSheetRow(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  rowIndex: number,
  row: SheetVideoRowInput
): Promise<void> {
  const range = `${escapeTabNameForRange(tabName)}!A${rowIndex}:L${rowIndex}`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        values: [rowToSheetValues(row)],
      }),
    }
  );
}

export async function clearSheetRow(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  rowIndex: number
): Promise<void> {
  const range = `${escapeTabNameForRange(tabName)}!A${rowIndex}:L${rowIndex}`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
}

export async function clearAllSheetRows(
  accessToken: string,
  spreadsheetId: string,
  tabName: string
): Promise<void> {
  const range = `${escapeTabNameForRange(tabName)}!A2:L500`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );
}

export async function batchUpdateSheetStatuses(
  accessToken: string,
  spreadsheetId: string,
  tabName: string,
  updates: Array<{ rowIndex: number; status: SheetRowStatus }>
): Promise<void> {
  if (updates.length === 0) return;

  const data = updates.map((u) => ({
    range: `${escapeTabNameForRange(tabName)}!J${u.rowIndex}`,
    values: [[u.status]],
  }));

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data,
      }),
    }
  );
}
