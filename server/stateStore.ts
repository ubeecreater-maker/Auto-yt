import fs from 'fs';
import os from 'os';
import path from 'path';
import type { ActivityLogEntry, AutomationState, EnvStatusSummary } from '../src/types/automation.js';
import {
  createEmptyAutomationState,
  DEFAULT_GITHUB_OWNER,
  DEFAULT_GITHUB_REPO,
  DEFAULT_SPREADSHEET_ID,
} from '../src/lib/initialState.js';
import { isValidGitHubSlug } from '../src/lib/sheetSchema.js';

const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL);
const IS_SERVERLESS = Boolean(
  IS_VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY
);
const STATE_FILE = IS_VERCEL
  ? '/tmp/automation_state.json'
  : IS_SERVERLESS
    ? path.join(os.tmpdir(), 'automation_state.json')
    : path.resolve(process.cwd(), 'state', 'automation_state.json');
const STATE_DIR = path.dirname(STATE_FILE);

let memoryState: AutomationState | null = null;

function ensureStateDir(): boolean {
  try {
    if (!fs.existsSync(STATE_DIR)) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
    }
    return true;
  } catch {
    return false;
  }
}

export function getEnvStatus(): EnvStatusSummary {
  return {
    github_pat_configured: Boolean(process.env.GITHUB_PAT && process.env.GITHUB_PAT.trim().length > 0),
    youtube_project_1_configured: Boolean(
      process.env.YOUTUBE_CLIENT_1_ID &&
        process.env.YOUTUBE_CLIENT_1_SECRET &&
        process.env.YOUTUBE_CLIENT_1_REFRESH_TOKEN
    ),
    youtube_project_2_configured: Boolean(
      process.env.YOUTUBE_CLIENT_2_ID &&
        process.env.YOUTUBE_CLIENT_2_SECRET &&
        process.env.YOUTUBE_CLIENT_2_REFRESH_TOKEN
    ),
    google_service_account_configured: Boolean(
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON &&
        process.env.GOOGLE_SERVICE_ACCOUNT_JSON.trim().length > 20
    ),
    google_sheet_id_env_configured: Boolean(
      process.env.GOOGLE_SHEET_ID && process.env.GOOGLE_SHEET_ID.trim().length > 10
    ),
    instagram_configured: Boolean(
      process.env.INSTAGRAM_ACCOUNT_ID &&
        process.env.INSTAGRAM_ACCOUNT_ID.trim().length >= 5 &&
        process.env.INSTAGRAM_ACCESS_TOKEN &&
        process.env.INSTAGRAM_ACCESS_TOKEN.trim().length >= 20
    ),
  };
}

export function loadAutomationState(): AutomationState {
  if (memoryState) return memoryState;

  if (ensureStateDir() && fs.existsSync(STATE_FILE)) {
    try {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as AutomationState;
      if (parsed && parsed.version === 2 && parsed.settings && Array.isArray(parsed.logs)) {
        if (!parsed.settings.spreadsheet_id) {
          parsed.settings.spreadsheet_id =
            process.env.GOOGLE_SHEET_ID?.trim() || DEFAULT_SPREADSHEET_ID;
        }
        if (!parsed.settings.github_owner) {
          parsed.settings.github_owner = DEFAULT_GITHUB_OWNER;
        }
        if (!parsed.settings.github_repo) {
          parsed.settings.github_repo = DEFAULT_GITHUB_REPO;
        }
        memoryState = parsed;
        return memoryState;
      }
    } catch {
      // Fall through to clean empty state if file is unreadable
    }
  }

  memoryState = createEmptyAutomationState();
  saveAutomationState(memoryState);
  return memoryState;
}

export function saveAutomationState(nextState: AutomationState): AutomationState {
  memoryState = nextState;
  try {
    if (ensureStateDir()) {
      const tempPath = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(nextState, null, 2), 'utf-8');
      fs.renameSync(tempPath, STATE_FILE);
    }
  } catch {
    // On strict read-only serverless environments, keep in-memory state cleanly without crashing
  }
  return nextState;
}

export function appendActivityLog(
  source: ActivityLogEntry['source'],
  level: ActivityLogEntry['level'],
  message: string
): AutomationState {
  const state = loadAutomationState();
  const entry: ActivityLogEntry = {
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    source,
    level,
    message,
  };
  return saveAutomationState({
    ...state,
    logs: [...state.logs.slice(-99), entry],
  });
}

export async function dispatchSheetUploaderWorkflow(
  owner: string,
  repo: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; detail: string }> {
  const token = process.env.GITHUB_PAT;
  if (!token) {
    return {
      ok: false,
      status: 400,
      detail: 'GITHUB_PAT is not set in server environment secrets. Add it to trigger GitHub Actions from this dashboard.',
    };
  }
  if (!isValidGitHubSlug(owner) || !isValidGitHubSlug(repo)) {
    return {
      ok: false,
      status: 400,
      detail: 'Configure your GitHub Owner and Repository name in Settings & API Vault first.',
    };
  }

  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/dispatches`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'KathaFlow-Studio',
    },
    body: JSON.stringify({
      event_type: 'run-sheet-uploader',
      client_payload: payload,
    }),
  });

  if (res.status === 204 || res.ok) {
    return {
      ok: true,
      status: res.status,
      detail: `Dispatched YouTube Sheet Uploader workflow to ${owner}/${repo}.`,
    };
  }

  const errText = await res.text();
  return {
    ok: false,
    status: res.status,
    detail: `GitHub API returned ${res.status}: ${errText.slice(0, 220)}`,
  };
}
