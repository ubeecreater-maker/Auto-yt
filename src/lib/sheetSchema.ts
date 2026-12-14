import type {
  QuotaSummary,
  SheetRowStatus,
  SheetVideoFormat,
  SheetVideoRow,
  SheetVideoRowInput,
} from '../types/automation.js';

export const YOUTUBE_UPLOAD_QUOTA_COST = 1600;
export const YOUTUBE_THUMBNAIL_QUOTA_COST = 50;
export const YOUTUBE_DAILY_PROJECT_LIMIT = 10000;

export const DEFAULT_PUBLISH_SLOTS_IST: string[] = [
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '20:00',
];

export const SHEET_HEADERS = [
  'Row ID',
  'Date (IST)',
  'Format',
  'Title',
  'Description',
  'Tags',
  'Video URL / Drive Link',
  'Thumbnail URL / Drive Link',
  'Scheduled Time (IST)',
  'Status',
  'YouTube Video ID',
  'Notes / Error',
] as const;

const VALID_STATUSES: SheetRowStatus[] = [
  'Ready',
  'Uploading',
  'Scheduled',
  'Published',
  'Failed',
  'Paused',
];

export function formatIstDateString(date: Date = new Date()): string {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildIstPublishIso(dateIst: string, timeHHMM: string): string {
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(dateIst.trim())
    ? dateIst.trim()
    : formatIstDateString();
  const cleanTime = /^\d{2}:\d{2}$/.test(timeHHMM.trim()) ? timeHHMM.trim() : '09:00';
  return `${cleanDate}T${cleanTime}:00+05:30`;
}

/**
 * Extracts a Google Spreadsheet ID from either a full Google Sheets URL
 * or a raw spreadsheet ID string.
 */
export function extractSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{15,})/);
  if (urlMatch) return urlMatch[1];

  if (/^[a-zA-Z0-9-_]{15,120}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Extracts a Google Drive file ID from common share/view/download link formats.
 */
export function extractGoogleDriveFileId(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  const patterns = [
    /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/i,
    /drive\.google\.com\/open\?id=([a-zA-Z0-9_-]{10,})/i,
    /drive\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})/i,
    /drive\.google\.com\/thumbnail\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})/i,
  ];

  for (const regex of patterns) {
    const m = trimmed.match(regex);
    if (m) return m[1];
  }

  return null;
}

/**
 * Converts a thumbnail URL (including Google Drive share links) into a safe
 * HTTPS preview URL for the dashboard. Rejects non-HTTP(S) schemes.
 */
export function toDirectPreviewImageUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  const driveId = extractGoogleDriveFileId(trimmed);
  if (driveId) {
    return `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w640`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function isValidSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export interface VideoPreviewTarget {
  kind: 'drive-embed' | 'direct-video' | 'unsupported';
  src: string | null;
}

/**
 * Resolves a sheet video URL into an in-app preview source:
 * - Google Drive links -> official /file/d/<id>/preview iframe URL
 * - Direct HTTPS video URLs (.mp4, .webm, .mov, or direct media URL) -> native <video> source
 */
export function resolveVideoPreviewTarget(url: string): VideoPreviewTarget {
  const trimmed = url.trim();
  if (!trimmed) return { kind: 'unsupported', src: null };

  const driveId = extractGoogleDriveFileId(trimmed);
  if (driveId) {
    return {
      kind: 'drive-embed',
      src: `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/preview`,
    };
  }

  if (isValidSafeHttpUrl(trimmed)) {
    return {
      kind: 'direct-video',
      src: trimmed,
    };
  }

  return { kind: 'unsupported', src: null };
}

export interface RowReadinessAudit {
  isUploadReady: boolean;
  hasValidTitle: boolean;
  hasValidVideoUrl: boolean;
  hasThumbnailUrl: boolean;
  hasValidSchedule: boolean;
  issues: string[];
}

/**
 * Pure audit of whether a real Google Sheet row has all fields needed for autonomous YouTube upload.
 */
export function auditSheetRowReadiness(row: SheetVideoRow): RowReadinessAudit {
  const issues: string[] = [];
  const hasValidTitle = row.title.trim().length >= 3 && row.title.trim().length <= 100;
  const hasValidVideoUrl = isValidSafeHttpUrl(row.videoUrl);
  const hasThumbnailUrl = isValidSafeHttpUrl(row.thumbnailUrl);
  const hasValidSchedule =
    /^\d{4}-\d{2}-\d{2}$/.test(row.dateIst.trim()) &&
    /^\d{2}:\d{2}$/.test(row.scheduledTimeIst.trim());

  if (!hasValidTitle) issues.push('Missing or invalid title (must be 3–100 chars)');
  if (!hasValidVideoUrl) issues.push('Missing real MP4 or Google Drive video link');
  if (!hasValidSchedule) issues.push('Invalid IST date (YYYY-MM-DD) or time (HH:MM)');

  return {
    isUploadReady: hasValidTitle && hasValidVideoUrl && hasValidSchedule,
    hasValidTitle,
    hasValidVideoUrl,
    hasThumbnailUrl,
    hasValidSchedule,
    issues,
  };
}

export function normalizeFormat(raw: string | undefined): SheetVideoFormat {
  const val = (raw ?? '').trim().toLowerCase();
  if (val.includes('full') || val.includes('16:9') || val.includes('long')) {
    return 'Full';
  }
  return 'Short';
}

export function normalizeStatus(raw: string | undefined): SheetRowStatus {
  const val = (raw ?? '').trim().toLowerCase();
  const exact = VALID_STATUSES.find((s) => s.toLowerCase() === val);
  if (exact) return exact;
  if (val === 'live' || val === 'public') return 'Published';
  if (val === 'pending' || val === 'queued' || val === 'new' || val === '') return 'Ready';
  if (val === 'error') return 'Failed';
  return 'Ready';
}

function findHeaderColumnIndex(headers: string[], aliases: string[], fallbackIndex: number): number {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const alias of aliases) {
    const idx = normalized.findIndex((h) => h === alias || h.includes(alias));
    if (idx !== -1) return idx;
  }
  return fallbackIndex;
}

/**
 * Parses Google Sheets A1:L values (row 1 = headers, rows 2+ = data) into typed SheetVideoRow objects.
 * Supports header-based matching with safe positional fallback and skips completely empty rows.
 */
export function parseSheetValuesToRows(values: string[][] | undefined): SheetVideoRow[] {
  if (!Array.isArray(values) || values.length <= 1) {
    return [];
  }

  const headerRow = values[0] ?? [];
  const col = {
    rowId: findHeaderColumnIndex(headerRow, ['row id', 'id'], 0),
    dateIst: findHeaderColumnIndex(headerRow, ['date (ist)', 'date'], 1),
    format: findHeaderColumnIndex(headerRow, ['format', 'type', 'aspect'], 2),
    title: findHeaderColumnIndex(headerRow, ['title'], 3),
    description: findHeaderColumnIndex(headerRow, ['description', 'desc'], 4),
    tags: findHeaderColumnIndex(headerRow, ['tags', 'keywords'], 5),
    videoUrl: findHeaderColumnIndex(headerRow, ['video url', 'video link', 'video'], 6),
    thumbnailUrl: findHeaderColumnIndex(headerRow, ['thumbnail url', 'thumbnail link', 'thumbnail'], 7),
    scheduledTimeIst: findHeaderColumnIndex(headerRow, ['scheduled time', 'schedule', 'time'], 8),
    status: findHeaderColumnIndex(headerRow, ['status'], 9),
    youtubeVideoId: findHeaderColumnIndex(headerRow, ['youtube video id', 'video id', 'yt id'], 10),
    notes: findHeaderColumnIndex(headerRow, ['notes', 'error'], 11),
  };

  const rows: SheetVideoRow[] = [];

  for (let i = 1; i < values.length; i++) {
    const raw = values[i] ?? [];
    const hasAnyValue = raw.some((cell) => String(cell ?? '').trim().length > 0);
    if (!hasAnyValue) continue;

    const get = (idx: number) => String(raw[idx] ?? '').trim();

    rows.push({
      rowIndex: i + 1, // 1-based spreadsheet row index
      rowId: get(col.rowId) || `ROW-${i + 1}`,
      dateIst: get(col.dateIst) || formatIstDateString(),
      format: normalizeFormat(get(col.format)),
      title: get(col.title),
      description: get(col.description),
      tags: get(col.tags),
      videoUrl: get(col.videoUrl),
      thumbnailUrl: get(col.thumbnailUrl),
      scheduledTimeIst: get(col.scheduledTimeIst) || '09:00',
      status: normalizeStatus(get(col.status)),
      youtubeVideoId: get(col.youtubeVideoId),
      notes: get(col.notes),
    });
  }

  return rows;
}

export function rowToSheetValues(row: SheetVideoRowInput): string[] {
  return [
    row.rowId.trim(),
    row.dateIst.trim(),
    row.format,
    row.title.trim(),
    row.description.trim(),
    row.tags.trim(),
    row.videoUrl.trim(),
    row.thumbnailUrl.trim(),
    row.scheduledTimeIst.trim(),
    row.status,
    row.youtubeVideoId.trim(),
    row.notes.trim(),
  ];
}

/**
 * Dual-Project YouTube Quota Router for Google Sheet rows:
 * Groups rows by Date (IST). For each day:
 *   - First 6 non-paused uploads -> Project 1 (6 x 1,600 = 9,600 / 10,000 units)
 *   - Remaining uploads -> Project 2 (up to 6 uploads / 9,650 units)
 */
export function assignYoutubeProjectForSheetRows(rows: SheetVideoRow[]): Map<number, 1 | 2> {
  const map = new Map<number, 1 | 2>();
  const countByDate = new Map<string, number>();

  for (const row of rows) {
    const dateKey = row.dateIst || 'default';
    const current = countByDate.get(dateKey) ?? 0;
    const project: 1 | 2 = current < 6 ? 1 : 2;
    map.set(row.rowIndex, project);
    countByDate.set(dateKey, current + 1);
  }

  return map;
}

/**
 * Computes real YouTube Data API v3 quota usage strictly from real rows
 * for the target date (defaults to the most recent date in the sheet, or today IST).
 */
export function computeSheetQuotaSummary(
  rows: SheetVideoRow[],
  targetDateIst?: string
): QuotaSummary {
  const dateToEvaluate =
    targetDateIst ||
    rows.find((r) => r.status === 'Ready' || r.status === 'Uploading')?.dateIst ||
    rows[rows.length - 1]?.dateIst ||
    formatIstDateString();

  const dayRows = rows.filter((r) => r.dateIst === dateToEvaluate && r.status !== 'Paused');
  const projectMap = assignYoutubeProjectForSheetRows(dayRows);

  let project1Used = 0;
  let project1Planned = 0;
  let project2Used = 0;
  let project2Planned = 0;

  for (const row of dayRows) {
    const project = projectMap.get(row.rowIndex) ?? 1;
    const cost =
      YOUTUBE_UPLOAD_QUOTA_COST + (row.thumbnailUrl.trim() ? YOUTUBE_THUMBNAIL_QUOTA_COST : 0);
    const consumed = row.status === 'Scheduled' || row.status === 'Published';

    if (project === 1) {
      project1Planned += cost;
      if (consumed) project1Used += cost;
    } else {
      project2Planned += cost;
      if (consumed) project2Used += cost;
    }
  }

  return {
    project1Used,
    project1Planned,
    project1Limit: YOUTUBE_DAILY_PROJECT_LIMIT,
    project2Used,
    project2Planned,
    project2Limit: YOUTUBE_DAILY_PROJECT_LIMIT,
    totalDailyPlanned: project1Planned + project2Planned,
  };
}

export function isValidYoutubeVideoId(id: string | undefined): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id.trim());
}

export function isValidGitHubSlug(value: string): boolean {
  return /^[a-zA-Z0-9._-]{1,100}$/.test(value);
}

export function mapYoutubeApiStatusToSheetStatus(ytStatus: {
  privacyStatus?: string;
  publishAt?: string;
  uploadStatus?: string;
}): SheetRowStatus {
  if (ytStatus.uploadStatus === 'failed' || ytStatus.uploadStatus === 'rejected') {
    return 'Failed';
  }
  if (ytStatus.privacyStatus === 'public') {
    return 'Published';
  }
  if (ytStatus.privacyStatus === 'private' && ytStatus.publishAt) {
    return 'Scheduled';
  }
  return 'Scheduled';
}

export function validateSheetRowInput(row: SheetVideoRowInput): string | null {
  if (row.title.trim().length < 3) {
    return 'Video title must be at least 3 characters.';
  }
  if (row.title.trim().length > 100) {
    return 'YouTube titles must be 100 characters or fewer.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.dateIst.trim())) {
    return 'Date (IST) must use YYYY-MM-DD format.';
  }
  if (!/^\d{2}:\d{2}$/.test(row.scheduledTimeIst.trim())) {
    return 'Scheduled Time (IST) must use 24-hour HH:MM format (e.g. 09:00 or 20:00).';
  }
  if (row.videoUrl.trim() && !isValidSafeHttpUrl(row.videoUrl)) {
    return 'Video URL must be a valid https:// direct MP4 or Google Drive link.';
  }
  if (row.thumbnailUrl.trim() && !isValidSafeHttpUrl(row.thumbnailUrl)) {
    return 'Thumbnail URL must be a valid https:// image or Google Drive link.';
  }
  return null;
}

/**
 * Generates the exact prompt the user pastes into their Gemini Scheduled Task
 * so Gemini generates videos overnight and populates the connected Google Sheet cleanly.
 */
export function buildGeminiTaskPrompt(options: {
  sheetTitle: string;
  sheetUrl: string;
  tabName: string;
  defaultSlots: string[];
  channelNiche: string;
  language: string;
  dailyShorts: number;
  dailyFull: number;
}): string {
  const totalCount = options.dailyShorts + options.dailyFull;
  const slotsPreview = options.defaultSlots.slice(0, Math.max(1, totalCount)).join(', ');
  const sheetRef = options.sheetTitle
    ? `"${options.sheetTitle}" (${options.sheetUrl || 'connected Google Sheet'})`
    : options.sheetUrl
      ? `my YouTube Automation Google Sheet (${options.sheetUrl})`
      : 'my YouTube Automation Google Sheet';

  return `Nightly YouTube Content Task (${options.channelNiche || 'Hindi Suspense & Mystery'} · ${options.language || 'Hindi / Hinglish'}):

Every night at 11:30 PM IST, prepare tomorrow's videos (${options.dailyShorts} YouTube Shorts 9:16 + ${options.dailyFull} Full Video 16:9) and append exact rows to tab "${options.tabName || 'VideoQueue'}" in ${sheetRef}.

Use these EXACT 12 columns in order:
1. Row ID: Unique ID (e.g., YYYYMMDD-01 to YYYYMMDD-${String(totalCount).padStart(2, '0')})
2. Date (IST): Tomorrow's date in YYYY-MM-DD format
3. Format: "Short" for 9:16 Shorts, or "Full" for 16:9 Full Video
4. Title: High-CTR YouTube title (max 100 chars; include #Shorts for Shorts)
5. Description: SEO description + hashtags (include 00:00 Chapters for Full videos)
6. Tags: Comma-separated YouTube tags (max 15 tags)
7. Video URL / Drive Link: Shareable Google Drive link ("Anyone with the link can view") or direct MP4 URL
8. Thumbnail URL / Drive Link: Shareable Google Drive link or direct 1280x720 PNG/JPG URL
9. Scheduled Time (IST): 24-hour IST slots in order: ${slotsPreview}
10. Status: Always set to "Ready"
11. YouTube Video ID: Leave blank (auto-filled by the uploader)
12. Notes / Error: Leave blank

Important rules:
- Never overwrite existing rows; only append new rows at the bottom.
- Ensure every Google Drive video & thumbnail file has link-sharing enabled so the morning YouTube uploader can fetch them automatically.`;
}
