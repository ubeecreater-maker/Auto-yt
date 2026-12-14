import type { AutomationState, EnvStatusSummary } from '../types/automation.js';
import { DEFAULT_PUBLISH_SLOTS_IST } from './sheetSchema.js';

function getServerEnv(key: string): string {
  if (typeof process !== 'undefined' && process.env && typeof process.env[key] === 'string') {
    return process.env[key]!.trim();
  }
  return '';
}

export function createEmptyEnvStatus(): EnvStatusSummary {
  return {
    github_pat_configured: false,
    youtube_project_1_configured: false,
    youtube_project_2_configured: false,
    google_service_account_configured: false,
    google_sheet_id_env_configured: false,
    instagram_configured: false,
  };
}

export const DEFAULT_SPREADSHEET_ID = '1vcyFPKdVlmTrFmZS693RogyPLUGptKCuxkPkIVCOrBE';
export const DEFAULT_SPREADSHEET_URL = `https://docs.google.com/spreadsheets/d/${DEFAULT_SPREADSHEET_ID}/edit?gid=0#gid=0`;
export const DEFAULT_GITHUB_OWNER = 'ubeecreater-maker';
export const DEFAULT_GITHUB_REPO = 'Auto-yt';

/**
 * 100% clean, zero-fake-data initial state.
 * Safe to run in both Node.js/Vercel serverless and browser environments.
 */
export function createEmptyAutomationState(): AutomationState {
  return {
    version: 2,
    settings: {
      spreadsheet_id: getServerEnv('GOOGLE_SHEET_ID') || DEFAULT_SPREADSHEET_ID,
      spreadsheet_title: '',
      sheet_tab: getServerEnv('GOOGLE_SHEET_TAB') || 'VideoQueue',
      channel_niche: '',
      channel_language: 'Hindi / Hinglish',
      daily_shorts_target: 10,
      daily_full_target: 1,
      github_owner: DEFAULT_GITHUB_OWNER,
      github_repo: DEFAULT_GITHUB_REPO,
      github_branch: 'main',
      youtube_client_1_id: '',
      youtube_client_2_id: '',
      publish_slots_ist: [...DEFAULT_PUBLISH_SLOTS_IST],
    },
    logs: [],
    last_dispatch_at: null,
    last_dispatch_status: null,
  };
}
