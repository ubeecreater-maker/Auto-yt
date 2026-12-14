import type { AutomationState } from '../types/automation';
import { DEFAULT_PUBLISH_SLOTS_IST } from './sheetSchema';

/**
 * 100% clean, zero-fake-data initial state.
 * All video rows come exclusively from the user's real connected Google Sheet.
 */
export function createEmptyAutomationState(): AutomationState {
  return {
    version: 2,
    settings: {
      spreadsheet_id: process.env.GOOGLE_SHEET_ID?.trim() || '',
      spreadsheet_title: '',
      sheet_tab: process.env.GOOGLE_SHEET_TAB?.trim() || 'VideoQueue',
      channel_niche: '',
      channel_language: 'Hindi / Hinglish',
      daily_shorts_target: 10,
      daily_full_target: 1,
      github_owner: '',
      github_repo: '',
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
