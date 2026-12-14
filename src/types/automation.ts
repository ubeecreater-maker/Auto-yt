export type SheetVideoFormat = 'Short' | 'Full';

export type SheetRowStatus =
  | 'Ready'
  | 'Uploading'
  | 'Scheduled'
  | 'Published'
  | 'Failed'
  | 'Paused';

export interface SheetVideoRow {
  rowIndex: number; // 1-based Google Sheet row number (row 2+)
  rowId: string;
  dateIst: string; // YYYY-MM-DD
  format: SheetVideoFormat;
  title: string;
  description: string;
  tags: string; // comma-separated
  videoUrl: string; // direct MP4 URL or Google Drive share link
  thumbnailUrl: string; // direct PNG/JPG URL or Google Drive share link
  scheduledTimeIst: string; // HH:MM (24-hour IST)
  status: SheetRowStatus;
  youtubeVideoId: string;
  notes: string;
}

export type SheetVideoRowInput = Omit<SheetVideoRow, 'rowIndex'>;

export interface ConnectedSheetInfo {
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  selectedTab: string;
  availableTabs: string[];
  lastSyncedAt: string | null;
}

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'success' | 'warn' | 'error';
  source: 'sheets' | 'youtube' | 'github' | 'settings';
  message: string;
}

export interface SettingsConfig {
  spreadsheet_id: string;
  spreadsheet_title: string;
  sheet_tab: string;
  channel_niche: string;
  channel_language: string;
  daily_shorts_target: number;
  daily_full_target: number;
  github_owner: string;
  github_repo: string;
  github_branch: string;
  youtube_client_1_id: string;
  youtube_client_2_id: string;
  publish_slots_ist: string[]; // 11 default IST slots (10 Shorts + 1 Full)
}

export interface EnvStatusSummary {
  github_pat_configured: boolean;
  youtube_project_1_configured: boolean;
  youtube_project_2_configured: boolean;
  google_service_account_configured: boolean;
  google_sheet_id_env_configured: boolean;
  instagram_configured: boolean;
}

export interface QuotaSummary {
  project1Used: number;
  project1Planned: number;
  project1Limit: number;
  project2Used: number;
  project2Planned: number;
  project2Limit: number;
  totalDailyPlanned: number;
}

export interface AutomationState {
  version: number;
  settings: SettingsConfig;
  logs: ActivityLogEntry[];
  last_dispatch_at: string | null;
  last_dispatch_status: string | null;
}
