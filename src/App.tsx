import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  FileSpreadsheet,
  LayoutDashboard,
  LogOut,
  Menu,
  Rocket,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  ActivityLogEntry,
  AutomationState,
  ConnectedSheetInfo,
  EnvStatusSummary,
  SettingsConfig,
  SheetRowStatus,
  SheetVideoRow,
  SheetVideoRowInput,
} from './types/automation';
import {
  clearCachedAccessToken,
  completeGoogleRedirectSignIn,
  getGoogleAccessToken,
  googleSignIn,
  googleSignInWithRedirect,
  googleSignOut,
  initGoogleAuth,
} from './lib/googleAuth';
import {
  appendSheetRow,
  batchUpdateSheetStatuses,
  clearAllSheetRows,
  clearSheetRow,
  createAutomationSpreadsheet,
  fetchSheetRows,
  fetchSpreadsheetMetadata,
  GoogleSheetsAuthError,
  initializeHeadersIfEmpty,
  updateSheetRow,
} from './lib/googleSheetsClient';
import {
  createEmptyAutomationState,
  createEmptyEnvStatus,
  DEFAULT_GITHUB_OWNER,
  DEFAULT_GITHUB_REPO,
  DEFAULT_SPREADSHEET_ID,
} from './lib/initialState';
import { computeSheetQuotaSummary } from './lib/sheetSchema';
import CommandCenter, { type GitHubRunSummary } from './components/CommandCenter';
import SheetQueueView from './components/SheetQueueView';
import GeminiTaskGuideView from './components/GeminiTaskGuideView';
import SettingsVaultView from './components/SettingsVaultView';
import GoogleSignInButton from './components/GoogleSignInButton';
import ConfirmActionModal, { type ConfirmDialogState } from './components/ConfirmActionModal';
import PWAInstallButton from './components/PWAInstallButton';
import OfflineIndicator from './components/OfflineIndicator';
import { formatApiFailureMessage, parseJsonSafe } from './lib/safeFetch';

type TabKey = 'overview' | 'sheet' | 'gemini-task' | 'settings';

interface StatusResponse {
  state: AutomationState;
  envStatus: EnvStatusSummary;
}

const LOCAL_STATE_KEY = 'kathaflow_automation_state_v2';
const LOCAL_SHEET_CACHE_KEY = 'kathaflow_sheet_snapshot_v1';

interface CachedSheetSnapshot {
  sheetInfo: ConnectedSheetInfo;
  rows: SheetVideoRow[];
}

function loadCachedSheetSnapshot(): CachedSheetSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_SHEET_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSheetSnapshot>;
    if (parsed?.sheetInfo?.spreadsheetId && Array.isArray(parsed.rows)) {
      return { sheetInfo: parsed.sheetInfo, rows: parsed.rows };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function saveCachedSheetSnapshot(sheetInfo: ConnectedSheetInfo | null, rows: SheetVideoRow[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (!sheetInfo) {
      window.localStorage.removeItem(LOCAL_SHEET_CACHE_KEY);
      return;
    }
    window.localStorage.setItem(LOCAL_SHEET_CACHE_KEY, JSON.stringify({ sheetInfo, rows }));
  } catch {
    // Ignore storage quota errors
  }
}

function loadLocalFallbackState(): AutomationState {
  const empty = createEmptyAutomationState();
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(LOCAL_STATE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<AutomationState>;
    if (parsed && parsed.version === 2 && parsed.settings) {
      return {
        ...empty,
        ...parsed,
        settings: {
          ...empty.settings,
          ...parsed.settings,
          spreadsheet_id: parsed.settings.spreadsheet_id || empty.settings.spreadsheet_id,
          sheet_tab: parsed.settings.sheet_tab || empty.settings.sheet_tab,
          github_owner: parsed.settings.github_owner || empty.settings.github_owner,
          github_repo: parsed.settings.github_repo || empty.settings.github_repo,
        },
        logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return empty;
}

function saveLocalFallbackState(state: AutomationState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'sheet', label: 'Sheet Queue', icon: FileSpreadsheet },
  { key: 'gemini-task', label: 'Gemini Task Setup', icon: Sparkles },
  { key: 'settings', label: 'Settings & Vault', icon: Settings },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Server settings & real activity log state (falls back cleanly to localStorage if /api/status fails)
  const [serverData, setServerData] = useState<StatusResponse>(() => ({
    state: loadLocalFallbackState(),
    envStatus: createEmptyEnvStatus(),
  }));
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // Google Workspace Auth state (access token cached strictly in memory — never localStorage)
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [isGoogleAuthed, setIsGoogleAuthed] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Live Google Sheets state (ZERO fake data — loads from real synced sheet or server Service Account)
  const [initialSheetCache] = useState<CachedSheetSnapshot | null>(() => loadCachedSheetSnapshot());
  const [sheetInfo, setSheetInfo] = useState<ConnectedSheetInfo | null>(
    () => initialSheetCache?.sheetInfo ?? null
  );
  const [rows, setRows] = useState<SheetVideoRow[]>(() => initialSheetCache?.rows ?? []);
  const [isLoadingSheet, setIsLoadingSheet] = useState(false);
  const [isCreatingSheet, setIsCreatingSheet] = useState(false);
  const [isSyncingYoutube, setIsSyncingYoutube] = useState(false);
  const [isDispatching, setIsDispatching] = useState(false);
  const [githubRuns, setGithubRuns] = useState<GitHubRunSummary[]>([]);
  const [githubActionsUrl, setGithubActionsUrl] = useState(
    `https://github.com/${DEFAULT_GITHUB_OWNER}/${DEFAULT_GITHUB_REPO}/actions`
  );
  const [githubRunsError, setGithubRunsError] = useState<string | null>(null);
  const [isLoadingRuns, setIsLoadingRuns] = useState(false);

  // Mandatory explicit confirmation modal for all mutating/deleting Google Sheets calls
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 4500);
  }, []);

  const fetchServerStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (!res.ok) {
        throw new Error(`Status endpoint returned HTTP ${res.status}`);
      }
      const json = (await res.json()) as StatusResponse;
      if (!json?.state?.settings) {
        throw new Error('Unexpected response shape from /api/status');
      }
      // Preserve local spreadsheet selection if serverless cold start reset /tmp
      const local = loadLocalFallbackState();
      const mergedState: AutomationState = {
        ...json.state,
        settings: {
          ...json.state.settings,
          spreadsheet_id:
            json.state.settings.spreadsheet_id ||
            local.settings.spreadsheet_id ||
            DEFAULT_SPREADSHEET_ID,
          spreadsheet_title: json.state.settings.spreadsheet_title || local.settings.spreadsheet_title,
          sheet_tab: json.state.settings.sheet_tab || local.settings.sheet_tab,
          channel_niche: json.state.settings.channel_niche || local.settings.channel_niche,
          github_owner:
            json.state.settings.github_owner || local.settings.github_owner || DEFAULT_GITHUB_OWNER,
          github_repo:
            json.state.settings.github_repo || local.settings.github_repo || DEFAULT_GITHUB_REPO,
        },
        logs: json.state.logs.length > 0 ? json.state.logs : local.logs,
      };
      saveLocalFallbackState(mergedState);
      setServerData({
        state: mergedState,
        envStatus: json.envStatus ?? createEmptyEnvStatus(),
      });
    } catch {
      // Seamless localStorage fallback — never block the dashboard or Google Sheets Queue
      const fallbackState = loadLocalFallbackState();
      setServerData((prev) => ({
        state: fallbackState,
        envStatus: prev?.envStatus ?? createEmptyEnvStatus(),
      }));
    } finally {
      setLoading(false);
    }
  }, []);

  const recordLog = useCallback(
    async (
      source: ActivityLogEntry['source'],
      level: ActivityLogEntry['level'],
      message: string
    ) => {
      const entry: ActivityLogEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        source,
        level,
        message,
      };
      setServerData((prev) => {
        const nextState: AutomationState = {
          ...prev.state,
          logs: [...prev.state.logs.slice(-99), entry],
        };
        saveLocalFallbackState(nextState);
        return { ...prev, state: nextState };
      });

      try {
        await fetch('/api/logs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source, level, message }),
        });
      } catch {
        // Already persisted in local fallback state
      }
    },
    []
  );

  const fetchGithubRuns = useCallback(async () => {
    setIsLoadingRuns(true);
    try {
      const res = await fetch('/api/github/runs');
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        runs?: GitHubRunSummary[];
        repoUrl?: string;
        error?: string;
      };
      if (data.repoUrl) setGithubActionsUrl(data.repoUrl);
      if (data.ok && Array.isArray(data.runs)) {
        setGithubRuns(data.runs);
        setGithubRunsError(null);
      } else {
        setGithubRunsError(data.error || null);
      }
    } catch {
      // Non-blocking on offline or serverless fallback
    } finally {
      setIsLoadingRuns(false);
    }
  }, []);

  const fetchSheetViaServiceAccount = useCallback(
    async (spreadsheetId?: string, tab?: string, notifyOnSuccess = false) => {
      try {
        const params = new URLSearchParams();
        if (spreadsheetId) params.set('spreadsheetId', spreadsheetId);
        if (tab) params.set('tab', tab);
        const res = await fetch(`/api/sheets/read${params.toString() ? `?${params.toString()}` : ''}`);
        const parsed = await parseJsonSafe<{
          ok?: boolean;
          configured?: boolean;
          sheetInfo?: ConnectedSheetInfo;
          rows?: SheetVideoRow[];
          error?: string;
        }>(res);
        if (parsed.ok && parsed.data?.ok && parsed.data.sheetInfo && Array.isArray(parsed.data.rows)) {
          setSheetInfo(parsed.data.sheetInfo);
          setRows(parsed.data.rows);
          saveCachedSheetSnapshot(parsed.data.sheetInfo, parsed.data.rows);
          if (notifyOnSuccess) {
            showToast(`Refreshed ${parsed.data.rows.length} live row(s) from Google Sheets.`);
          }
          return true;
        }
      } catch {
        // Non-blocking fallback when server service account is not configured
      }
      return false;
    },
    [showToast]
  );

  useEffect(() => {
    void fetchServerStatus();
    void fetchGithubRuns();
    void fetchSheetViaServiceAccount();
  }, [fetchServerStatus, fetchGithubRuns, fetchSheetViaServiceAccount]);


  const handleSaveSettings = useCallback(
    async (updates: Partial<SettingsConfig>, silent = false) => {
      // Always persist locally right away so settings survive serverless cold starts or offline API
      setServerData((prev) => {
        const nextState: AutomationState = {
          ...prev.state,
          settings: {
            ...prev.state.settings,
            ...updates,
          },
        };
        saveLocalFallbackState(nextState);
        return { ...prev, state: nextState };
      });

      try {
        const res = await fetch('/api/settings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...updates, silent }),
        });
        if (res.ok) {
          await fetchServerStatus();
        }
      } catch {
        // Local fallback state is already updated cleanly
      }
    },
    [fetchServerStatus]
  );

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof GoogleSheetsAuthError) {
        clearCachedAccessToken();
        setIsGoogleAuthed(false);
        showToast(err.message);
      } else {
        showToast(err instanceof Error ? err.message : 'Google Sheets request failed.');
      }
    },
    [showToast]
  );

  const hasServerSheetBridge = serverData.envStatus.google_service_account_configured;
  const hasPersistentSheetAccess = isGoogleAuthed || hasServerSheetBridge;

  const mutateSheetViaServiceAccount = useCallback(async (payload: Record<string, unknown>) => {
    const res = await fetch('/api/sheets/mutate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const parsed = await parseJsonSafe<{
      ok?: boolean;
      sheetInfo?: ConnectedSheetInfo;
      rows?: SheetVideoRow[];
      error?: string;
    }>(res);
    if (!parsed.data) {
      throw new Error(
        formatApiFailureMessage(parsed.status, parsed.rawText, 'Google Sheet update failed.')
      );
    }
    if (!parsed.ok || !parsed.data.ok) {
      throw new Error(parsed.data.error || 'Google Sheet update failed.');
    }
    if (parsed.data.sheetInfo && Array.isArray(parsed.data.rows)) {
      setSheetInfo(parsed.data.sheetInfo);
      setRows(parsed.data.rows);
      saveCachedSheetSnapshot(parsed.data.sheetInfo, parsed.data.rows);
    }
  }, []);

  const connectAndLoadSpreadsheet = useCallback(
    async (spreadsheetId: string, preferredTab?: string) => {
      const token = getGoogleAccessToken();
      if (!token) {
        if (hasServerSheetBridge) {
          setIsLoadingSheet(true);
          try {
            const ok = await fetchSheetViaServiceAccount(spreadsheetId, preferredTab, true);
            if (ok) {
              await handleSaveSettings(
                {
                  spreadsheet_id: spreadsheetId,
                  ...(preferredTab ? { sheet_tab: preferredTab } : {}),
                },
                true
              );
              return;
            }
          } finally {
            setIsLoadingSheet(false);
          }
        }
        setIsGoogleAuthed(false);
        showToast('Please sign in with Google to access Google Sheets.');
        return;
      }

      setIsLoadingSheet(true);
      try {
        const meta = await fetchSpreadsheetMetadata(token, spreadsheetId);
        const tabToUse =
          preferredTab && meta.availableTabs.includes(preferredTab)
            ? preferredTab
            : meta.selectedTab;

        const loadedRows = await fetchSheetRows(token, meta.spreadsheetId, tabToUse);
        const connected: ConnectedSheetInfo = {
          ...meta,
          selectedTab: tabToUse,
          lastSyncedAt: new Date().toISOString(),
        };
        setSheetInfo(connected);
        setRows(loadedRows);
        saveCachedSheetSnapshot(connected, loadedRows);

        await handleSaveSettings(
          {
            spreadsheet_id: connected.spreadsheetId,
            spreadsheet_title: connected.spreadsheetTitle,
            sheet_tab: connected.selectedTab,
          },
          true
        );
        await recordLog(
          'sheets',
          'success',
          `Synced "${connected.spreadsheetTitle}" (${connected.selectedTab}): ${loadedRows.length} row(s).`
        );
      } catch (err) {
        handleAuthError(err);
        throw err;
      } finally {
        setIsLoadingSheet(false);
      }
    },
    [
      fetchSheetViaServiceAccount,
      handleAuthError,
      handleSaveSettings,
      hasServerSheetBridge,
      recordLog,
      showToast,
    ]
  );

  useEffect(() => {
    let active = true;

    void (async () => {
      try {
        const redirectResult = await completeGoogleRedirectSignIn();
        if (!active || !redirectResult) return;
        setGoogleUser(redirectResult.user);
        setIsGoogleAuthed(true);
        setAuthError(null);
        showToast(
          `Signed in as ${redirectResult.user.email || redirectResult.user.displayName || 'Google user'}.`
        );
        const local = loadLocalFallbackState();
        const targetSheetId = local.settings.spreadsheet_id || DEFAULT_SPREADSHEET_ID;
        if (targetSheetId) {
          await connectAndLoadSpreadsheet(targetSheetId, local.settings.sheet_tab);
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : 'Google redirect sign-in failed.';
        setAuthError(msg);
      }
    })();

    const unsubscribe = initGoogleAuth(
      (user) => {
        setGoogleUser(user);
        setIsGoogleAuthed(true);
      },
      (user) => {
        setGoogleUser(user);
        setIsGoogleAuthed(false);
      }
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [connectAndLoadSpreadsheet, showToast]);

  async function handleGoogleSignIn() {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const result = await googleSignIn();
      if (!result) {
        // Redirect flow started on mobile / popup-blocked browser
        showToast('Redirecting to Google Sign-In...');
        return;
      }
      setGoogleUser(result.user);
      setIsGoogleAuthed(true);
      showToast(
        `Signed in as ${result.user.email || result.user.displayName || 'Google user'}.`
      );

      const savedId = serverData.state.settings.spreadsheet_id || DEFAULT_SPREADSHEET_ID;
      const savedTab = serverData.state.settings.sheet_tab;
      if (savedId) {
        await connectAndLoadSpreadsheet(savedId, savedTab);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      setAuthError(msg);
      showToast(msg);
    } finally {
      setIsSigningIn(false);
    }
  }

  async function handleRedirectSignIn() {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      showToast('Redirecting to Google Sign-In...');
      await googleSignInWithRedirect();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Redirect Sign-In failed.';
      setAuthError(msg);
      setIsSigningIn(false);
    }
  }

  async function handleGoogleSignOut() {
    await googleSignOut();
    setGoogleUser(null);
    setIsGoogleAuthed(false);
    setSheetInfo(null);
    setRows([]);
    saveCachedSheetSnapshot(null, []);
    showToast('Signed out of Google Sheets.');
  }

  async function handleCreateSpreadsheet(title: string) {
    const token = getGoogleAccessToken();
    if (!token) {
      setIsGoogleAuthed(false);
      showToast('Please sign in with Google first.');
      return;
    }

    setIsCreatingSheet(true);
    try {
      const created = await createAutomationSpreadsheet(token, title);
      setSheetInfo(created);
      setRows([]);
      saveCachedSheetSnapshot(created, []);
      await handleSaveSettings(
        {
          spreadsheet_id: created.spreadsheetId,
          spreadsheet_title: created.spreadsheetTitle,
          sheet_tab: created.selectedTab,
        },
        true
      );
      await recordLog(
        'sheets',
        'success',
        `Created new 12-column Google Sheet "${created.spreadsheetTitle}".`
      );
      showToast(`Created Google Sheet "${created.spreadsheetTitle}" with 12 automation columns.`);
    } catch (err) {
      handleAuthError(err);
      throw err;
    } finally {
      setIsCreatingSheet(false);
    }
  }

  async function handleSelectTab(tabName: string) {
    if (!sheetInfo) return;
    if (getGoogleAccessToken()) {
      await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, tabName);
      return;
    }
    const ok = await fetchSheetViaServiceAccount(sheetInfo.spreadsheetId, tabName, true);
    if (!ok) {
      showToast('Sign in with Google to switch Sheet tabs.');
    }
  }

  async function handleRefreshSheet() {
    const targetId = sheetInfo?.spreadsheetId || serverData.state.settings.spreadsheet_id;
    const targetTab = sheetInfo?.selectedTab || serverData.state.settings.sheet_tab;
    if (!targetId) return;
    if (getGoogleAccessToken()) {
      await connectAndLoadSpreadsheet(targetId, targetTab);
      showToast('Refreshed rows from Google Sheets.');
      return;
    }
    setIsLoadingSheet(true);
    try {
      const ok = await fetchSheetViaServiceAccount(targetId, targetTab, true);
      if (!ok) {
        showToast('Reconnect Google Sheets (1 tap) to pull the latest live rows.');
      }
    } finally {
      setIsLoadingSheet(false);
    }
  }

  // Confirmation-gated Google Sheet mutations
  function requestAddRow(rowInput: SheetVideoRowInput) {
    if (!sheetInfo) return;
    setConfirmDialog({
      title: 'Append New Video Row to Google Sheet?',
      description: `This will append 1 new row to tab "${sheetInfo.selectedTab}" in "${sheetInfo.spreadsheetTitle}".`,
      details: [
        `Title: ${rowInput.title}`,
        `Format: ${rowInput.format} · Schedule: ${rowInput.dateIst} ${rowInput.scheduledTimeIst} IST`,
        `Status: ${rowInput.status}`,
      ],
      confirmLabel: 'Confirm & Append Row',
      tone: 'violet',
      onConfirm: async () => {
        const token = getGoogleAccessToken();
        if (token) {
          await initializeHeadersIfEmpty(token, sheetInfo.spreadsheetId, sheetInfo.selectedTab);
          await appendSheetRow(token, sheetInfo.spreadsheetId, sheetInfo.selectedTab, rowInput);
          await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
        } else if (hasServerSheetBridge) {
          await mutateSheetViaServiceAccount({
            action: 'append',
            spreadsheetId: sheetInfo.spreadsheetId,
            sheetTab: sheetInfo.selectedTab,
            row: rowInput,
          });
        } else {
          throw new GoogleSheetsAuthError('Please sign in with Google again.');
        }
        await recordLog('sheets', 'success', `Added row "${rowInput.title}" to Google Sheet.`);
        showToast(`Appended "${rowInput.title}" to Google Sheet.`);
      },
    });
  }

  function requestEditRow(rowIndex: number, rowInput: SheetVideoRowInput) {
    if (!sheetInfo) return;
    setConfirmDialog({
      title: `Update Row #${rowIndex} in Google Sheet?`,
      description: `This will overwrite cells A${rowIndex}:L${rowIndex} in "${sheetInfo.spreadsheetTitle}" (${sheetInfo.selectedTab}).`,
      details: [
        `Row ID: ${rowInput.rowId}`,
        `Title: ${rowInput.title}`,
        `Schedule: ${rowInput.dateIst} ${rowInput.scheduledTimeIst} IST · Status: ${rowInput.status}`,
      ],
      confirmLabel: 'Confirm & Update Row',
      tone: 'violet',
      onConfirm: async () => {
        const token = getGoogleAccessToken();
        if (token) {
          await updateSheetRow(
            token,
            sheetInfo.spreadsheetId,
            sheetInfo.selectedTab,
            rowIndex,
            rowInput
          );
          await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
        } else if (hasServerSheetBridge) {
          await mutateSheetViaServiceAccount({
            action: 'update',
            spreadsheetId: sheetInfo.spreadsheetId,
            sheetTab: sheetInfo.selectedTab,
            rowIndex,
            row: rowInput,
          });
        } else {
          throw new GoogleSheetsAuthError('Please sign in with Google again.');
        }
        await recordLog(
          'sheets',
          'info',
          `Updated row #${rowIndex} ("${rowInput.title}") in Google Sheet.`
        );
        showToast(`Updated row #${rowIndex} in Google Sheet.`);
      },
    });
  }

  function requestDeleteRow(row: SheetVideoRow) {
    if (!sheetInfo) return;
    setConfirmDialog({
      title: `Clear Row #${row.rowIndex} from Google Sheet?`,
      description: `This will permanently clear all data in cells A${row.rowIndex}:L${row.rowIndex} in "${sheetInfo.spreadsheetTitle}" (${sheetInfo.selectedTab}).`,
      details: [
        `Row ID: ${row.rowId}`,
        `Title: ${row.title || '(Untitled)'}`,
        `Status: ${row.status}`,
      ],
      confirmLabel: 'Clear Row in Sheet',
      tone: 'danger',
      onConfirm: async () => {
        const token = getGoogleAccessToken();
        if (token) {
          await clearSheetRow(token, sheetInfo.spreadsheetId, sheetInfo.selectedTab, row.rowIndex);
          await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
        } else if (hasServerSheetBridge) {
          await mutateSheetViaServiceAccount({
            action: 'clear',
            spreadsheetId: sheetInfo.spreadsheetId,
            sheetTab: sheetInfo.selectedTab,
            rowIndex: row.rowIndex,
          });
        } else {
          throw new GoogleSheetsAuthError('Please sign in with Google again.');
        }
        await recordLog(
          'sheets',
          'warn',
          `Cleared row #${row.rowIndex} ("${row.rowId}") in Google Sheet.`
        );
        showToast(`Cleared row #${row.rowIndex} in Google Sheet.`);
      },
    });
  }

  async function requestSyncYoutubeToSheet() {
    if (!sheetInfo) return;
    const rowsWithIds = rows.filter((r) => r.youtubeVideoId.trim().length > 0);
    if (rowsWithIds.length === 0) {
      showToast('No uploaded YouTube Video IDs exist in your sheet yet.');
      return;
    }

    setIsSyncingYoutube(true);
    try {
      const res = await fetch('/api/youtube/check-videos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoIds: rowsWithIds.map((r) => r.youtubeVideoId) }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        statuses?: Record<string, SheetRowStatus>;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.statuses) {
        showToast(json.error || 'YouTube status check failed.');
        return;
      }

      const updates: Array<{
        rowIndex: number;
        title: string;
        prev: SheetRowStatus;
        status: SheetRowStatus;
      }> = [];
      for (const r of rowsWithIds) {
        const liveStatus = json.statuses[r.youtubeVideoId.trim()];
        if (liveStatus && liveStatus !== r.status) {
          updates.push({
            rowIndex: r.rowIndex,
            title: r.title,
            prev: r.status,
            status: liveStatus,
          });
        }
      }

      if (updates.length === 0) {
        showToast('All uploaded YouTube video statuses in your Google Sheet are already up to date.');
        return;
      }

      setConfirmDialog({
        title: `Update ${updates.length} Video Status(es) in Google Sheet?`,
        description: `YouTube Data API v3 reported updated publish statuses for ${updates.length} row(s). Confirm to write these live statuses into "${sheetInfo.spreadsheetTitle}".`,
        details: updates
          .slice(0, 6)
          .map((u) => `Row #${u.rowIndex} (${u.title}): ${u.prev} → ${u.status}`),
        confirmLabel: 'Confirm & Write Statuses',
        tone: 'violet',
        onConfirm: async () => {
          const token = getGoogleAccessToken();
          const statusUpdates = updates.map((u) => ({ rowIndex: u.rowIndex, status: u.status }));
          if (token) {
            await batchUpdateSheetStatuses(
              token,
              sheetInfo.spreadsheetId,
              sheetInfo.selectedTab,
              statusUpdates
            );
            await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
          } else if (hasServerSheetBridge) {
            await mutateSheetViaServiceAccount({
              action: 'batchStatus',
              spreadsheetId: sheetInfo.spreadsheetId,
              sheetTab: sheetInfo.selectedTab,
              updates: statusUpdates,
            });
          } else {
            throw new GoogleSheetsAuthError('Please sign in with Google again.');
          }
          await recordLog(
            'youtube',
            'success',
            `Wrote ${updates.length} live YouTube status update(s) back to Google Sheet.`
          );
          showToast(`Updated ${updates.length} row status(es) in Google Sheet.`);
        },
      });
    } catch {
      showToast('YouTube status check could not reach server API.');
    } finally {
      setIsSyncingYoutube(false);
    }
  }

  async function handleProceedConfirm() {
    if (!confirmDialog) return;
    setConfirmBusy(true);
    try {
      await confirmDialog.onConfirm();
      setConfirmDialog(null);
    } catch (err) {
      handleAuthError(err);
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleDispatchUploader(
    mode: 'check-only' | 'upload' = 'upload',
    targetRowIndex?: number
  ) {
    setIsDispatching(true);
    try {
      const res = await fetch('/api/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode,
          ...(targetRowIndex ? { targetRowIndex } : {}),
          spreadsheetId: sheetInfo?.spreadsheetId || serverData.state.settings.spreadsheet_id,
          sheetTab: sheetInfo?.selectedTab || serverData.state.settings.sheet_tab,
        }),
      });
      const parsed = await parseJsonSafe<{ message?: string; error?: string }>(res);
      if (!parsed.data) {
        showToast(
          formatApiFailureMessage(
            parsed.status,
            parsed.rawText,
            'Could not trigger GitHub Actions uploader.'
          )
        );
        return;
      }
      if (!parsed.ok) {
        showToast(parsed.data.error || 'Could not trigger GitHub Actions uploader.');
        return;
      }
      showToast(parsed.data.message || 'Dispatched GitHub Actions YouTube Uploader.');
      await fetchServerStatus();
      window.setTimeout(() => void fetchGithubRuns(), 3500);
    } catch {
      showToast('Could not reach /api/trigger. Check your server environment settings.');
    } finally {
      setIsDispatching(false);
    }
  }

  function handleUploadSingleRow(row: SheetVideoRow) {
    if (!sheetInfo) return;
    if (row.status === 'Ready') {
      void handleDispatchUploader('upload', row.rowIndex);
      return;
    }

    // For Failed or Paused rows, confirm before resetting Status -> Ready in Google Sheet and retrying upload
    setConfirmDialog({
      title: `Retry Upload for Row #${row.rowIndex}?`,
      description: `This will set Status to "Ready" in "${sheetInfo.spreadsheetTitle}" (${sheetInfo.selectedTab}) and trigger an immediate YouTube upload for this video.`,
      details: [
        `Row ID: ${row.rowId}`,
        `Title: ${row.title || '(Untitled)'}`,
        `Previous Status: ${row.status} → Ready (past IST slots auto-shift +15m)`,
      ],
      confirmLabel: 'Confirm & Retry Upload',
      tone: 'violet',
      onConfirm: async () => {
        const token = getGoogleAccessToken();
        if (token) {
          await batchUpdateSheetStatuses(token, sheetInfo.spreadsheetId, sheetInfo.selectedTab, [
            { rowIndex: row.rowIndex, status: 'Ready' },
          ]);
          await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
        } else if (hasServerSheetBridge) {
          await mutateSheetViaServiceAccount({
            action: 'batchStatus',
            spreadsheetId: sheetInfo.spreadsheetId,
            sheetTab: sheetInfo.selectedTab,
            updates: [{ rowIndex: row.rowIndex, status: 'Ready' }],
          });
        } else {
          throw new GoogleSheetsAuthError('Please sign in with Google again.');
        }
        await recordLog(
          'sheets',
          'info',
          `Reset Row #${row.rowIndex} ("${row.title}") to Ready for immediate retry.`
        );
        await handleDispatchUploader('upload', row.rowIndex);
      },
    });
  }

  function requestRetryAllFailed() {
    if (!sheetInfo) return;
    const failedRows = rows.filter((r) => r.status === 'Failed');
    if (failedRows.length === 0) return;

    setConfirmDialog({
      title: `Retry ${failedRows.length} Failed Video(s)?`,
      description: `This will reset ${failedRows.length} Failed row(s) back to "Ready" in "${sheetInfo.spreadsheetTitle}" (${sheetInfo.selectedTab}) and dispatch the YouTube Uploader immediately.`,
      details: failedRows
        .slice(0, 6)
        .map((r) => `Row #${r.rowIndex} (${r.rowId}): ${r.title || '(Untitled)'}`),
      confirmLabel: `Reset & Retry ${failedRows.length} Row(s)`,
      tone: 'violet',
      onConfirm: async () => {
        const token = getGoogleAccessToken();
        const updates = failedRows.map((r) => ({ rowIndex: r.rowIndex, status: 'Ready' as const }));
        if (token) {
          await batchUpdateSheetStatuses(
            token,
            sheetInfo.spreadsheetId,
            sheetInfo.selectedTab,
            updates
          );
          await connectAndLoadSpreadsheet(sheetInfo.spreadsheetId, sheetInfo.selectedTab);
        } else if (hasServerSheetBridge) {
          await mutateSheetViaServiceAccount({
            action: 'batchStatus',
            spreadsheetId: sheetInfo.spreadsheetId,
            sheetTab: sheetInfo.selectedTab,
            updates,
          });
        } else {
          throw new GoogleSheetsAuthError('Please sign in with Google again.');
        }
        await recordLog(
          'sheets',
          'info',
          `Reset ${failedRows.length} failed row(s) back to Ready and triggered uploader.`
        );
        await handleDispatchUploader('upload');
      },
    });
  }

  async function handleClearLogs() {
    setServerData((prev) => {
      const nextState: AutomationState = { ...prev.state, logs: [] };
      saveLocalFallbackState(nextState);
      return { ...prev, state: nextState };
    });
    try {
      await fetch('/api/logs', { method: 'DELETE' });
    } catch {
      // Local logs already cleared
    }
  }

  function requestResetStudioQueue() {
    const targetId = sheetInfo?.spreadsheetId || serverData.state.settings.spreadsheet_id;
    const targetTab = sheetInfo?.selectedTab || serverData.state.settings.sheet_tab;
    const sheetLabel = sheetInfo?.spreadsheetTitle || 'your connected Google Sheet';

    setConfirmDialog({
      title: 'Reset Studio Queue & Start Fresh?',
      description: `This will clear all old video rows in "${sheetLabel}" (${targetTab}) and wipe dashboard Activity Logs so you can restart cleanly from Day 1.`,
      details: [
        `Clears all data rows (A2:L500) in tab "${targetTab}" — Row 1 column headers stay intact`,
        `Currently ${rows.length} row(s) in queue + ${serverData.state.logs.length} activity log(s) will be cleared`,
        'Keeps your YouTube, Instagram, GitHub, and Google Sheet API secrets 100% safe',
        'Note: Already-uploaded YouTube videos are never deleted automatically — remove old videos in YouTube Studio if needed',
      ],
      confirmLabel: 'Confirm & Reset Everything',
      tone: 'danger',
      onConfirm: async () => {
        if (targetId) {
          const token = getGoogleAccessToken();
          if (token) {
            await clearAllSheetRows(token, targetId, targetTab);
          } else if (hasServerSheetBridge) {
            await mutateSheetViaServiceAccount({
              action: 'clearAll',
              spreadsheetId: targetId,
              sheetTab: targetTab,
            });
          } else if (rows.length > 0) {
            throw new GoogleSheetsAuthError(
              'Please sign in with Google again to clear rows in your Google Sheet.'
            );
          }
        }

        try {
          await fetch('/api/reset', { method: 'POST' });
        } catch {
          // Local reset still proceeds cleanly
        }

        const updatedInfo = sheetInfo
          ? { ...sheetInfo, lastSyncedAt: new Date().toISOString() }
          : null;
        if (updatedInfo) {
          setSheetInfo(updatedInfo);
        }
        setRows([]);
        saveCachedSheetSnapshot(updatedInfo, []);

        setServerData((prev) => {
          const nextState: AutomationState = {
            ...prev.state,
            logs: [],
            last_dispatch_at: null,
            last_dispatch_status: null,
          };
          saveLocalFallbackState(nextState);
          return { ...prev, state: nextState };
        });

        showToast('Fresh start complete! Queue & logs cleared — ready for your new videos.');
      },
    });
  }

  const quota = useMemo(() => computeSheetQuotaSummary(rows), [rows]);
  const activeNavMeta = NAV_ITEMS.find((n) => n.key === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-[248px] lg:shrink-0 border-r border-zinc-800/80 bg-[#09090b] sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-zinc-800/80">
          <span className="font-display text-base font-bold tracking-tight text-zinc-100 whitespace-nowrap">
            KathaFlow Studio
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Studio navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-zinc-900 text-zinc-100 border border-zinc-800'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/50 border border-transparent'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${active ? 'text-violet-400' : 'text-zinc-500'}`}
                  aria-hidden="true"
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-zinc-800/80 text-xs space-y-3">
          <PWAInstallButton />

          {googleUser ? (
            <div className="space-y-1.5">
              <div className="text-zinc-300 font-medium truncate">
                {googleUser.email || googleUser.displayName}
              </div>
              {hasServerSheetBridge ? (
                <div className="text-[11px] text-emerald-400">Persistent Sheet sync active</div>
              ) : (
                !isGoogleAuthed && (
                  <button
                    type="button"
                    disabled={isSigningIn}
                    onClick={() => void handleGoogleSignIn()}
                    className="text-violet-400 hover:text-violet-300 font-medium block text-left disabled:opacity-50"
                  >
                    {isSigningIn ? 'Reconnecting...' : 'Reconnect Sheets (1 tap)'}
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => void handleGoogleSignOut()}
                className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-zinc-100"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          ) : hasServerSheetBridge ? (
            <div className="space-y-1.5">
              <div className="text-[11px] text-emerald-400">Google Sheet auto-synced</div>
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleGoogleSignIn()}
                className="text-zinc-400 hover:text-zinc-100 text-[11px] underline underline-offset-2 disabled:opacity-50"
              >
                {isSigningIn ? 'Signing in...' : 'Sign in with Google (optional)'}
              </button>
            </div>
          ) : (
            <div className="text-zinc-500">
              Google Sheets: <span className="text-zinc-400">Not signed in</span>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-[#09090b] border-r border-zinc-800 flex flex-col h-full">
            <div className="h-14 px-4 flex items-center justify-between border-b border-zinc-800">
              <span className="font-display text-base font-bold text-zinc-100">
                KathaFlow Studio
              </span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="p-3 space-y-1 flex-1" aria-label="Mobile navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-3 rounded-lg text-sm font-medium ${
                      active
                        ? 'bg-zinc-900 text-zinc-100 border border-zinc-800'
                        : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${active ? 'text-violet-400' : 'text-zinc-500'}`}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-zinc-800 text-xs space-y-3">
              <PWAInstallButton />
              {googleUser && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-300 truncate">
                    {googleUser.email || googleUser.displayName}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void handleGoogleSignOut();
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 shrink-0"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-4 sm:px-6 border-b border-zinc-800/80 bg-[#09090b]/95 backdrop-blur sticky top-0 z-30 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-zinc-500 hidden sm:inline">Sheet Automation</span>
              <span className="text-zinc-600 hidden sm:inline" aria-hidden="true">/</span>
              <h1 className="font-semibold text-zinc-100 truncate">{activeNavMeta.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton compact />
            {!hasPersistentSheetAccess ? (
              <GoogleSignInButton
                onClick={() => void handleGoogleSignIn()}
                disabled={isSigningIn}
                label={
                  isSigningIn
                    ? 'Connecting...'
                    : googleUser
                      ? 'Reconnect Sheets'
                      : 'Sign in with Google'
                }
              />
            ) : (
              <button
                type="button"
                disabled={isDispatching || !serverData.state.settings.spreadsheet_id}
                onClick={() => void handleDispatchUploader('upload')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold disabled:opacity-50 transition-colors whitespace-nowrap ${
                  activeTab === 'overview'
                    ? 'bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100'
                    : 'bg-violet-600 hover:bg-violet-500 text-white'
                }`}
              >
                <Rocket className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isDispatching ? 'Dispatching...' : 'Run Uploader'}</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto">
          {authError && (
            <div
              role="alert"
              className="mb-4 px-4 py-3.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs sm:text-sm text-rose-100 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="font-semibold text-rose-200">Google Sign-In Error</div>
                  <p className="font-mono text-xs text-rose-100/90 break-words">{authError}</p>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss sign-in error"
                  onClick={() => setAuthError(null)}
                  className="text-rose-300 hover:text-white shrink-0 p-1"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void handleRedirectSignIn()}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
                >
                  Try Mobile Redirect Sign-In
                </button>
              </div>
            </div>
          )}

          {toast && (
            <div
              role="status"
              className="mb-4 px-4 py-3 rounded-lg bg-[#121216] border border-violet-500/40 text-sm text-zinc-100 flex items-center justify-between gap-4"
            >
              <span>{toast}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToast(null)}
                className="text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="h-32 rounded-xl bg-[#121216] border border-zinc-800/80 animate-pulse"
                />
              ))}
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <CommandCenter
                  isGoogleAuthed={isGoogleAuthed}
                  googleUserEmail={googleUser?.email || null}
                  isSigningIn={isSigningIn}
                  sheetInfo={sheetInfo}
                  rows={rows}
                  quota={quota}
                  settings={serverData.state.settings}
                  envStatus={serverData.envStatus}
                  logs={serverData.state.logs}
                  lastDispatchAt={serverData.state.last_dispatch_at}
                  isSyncingSheet={isLoadingSheet}
                  isDispatching={isDispatching}
                  githubRuns={githubRuns}
                  githubActionsUrl={githubActionsUrl}
                  githubRunsError={githubRunsError}
                  isLoadingRuns={isLoadingRuns}
                  onGoogleSignIn={() => void handleGoogleSignIn()}
                  onRefreshSheet={() => void handleRefreshSheet()}
                  onRefreshGithubRuns={() => void fetchGithubRuns()}
                  onDispatchUploader={(mode) => void handleDispatchUploader(mode)}
                  onClearLogs={() => void handleClearLogs()}
                  onNavigateTab={(tab) => setActiveTab(tab)}
                />
              )}

              {activeTab === 'sheet' && (
                <SheetQueueView
                  isGoogleAuthed={isGoogleAuthed}
                  hasServerSheetBridge={hasServerSheetBridge}
                  isSigningIn={isSigningIn}
                  sheetInfo={sheetInfo}
                  savedSpreadsheetId={serverData.state.settings.spreadsheet_id}
                  rows={rows}
                  isLoadingSheet={isLoadingSheet}
                  isCreatingSheet={isCreatingSheet}
                  isSyncingYoutube={isSyncingYoutube}
                  isDispatching={isDispatching}
                  onGoogleSignIn={() => void handleGoogleSignIn()}
                  onConnectSpreadsheet={(id) => connectAndLoadSpreadsheet(id)}
                  onCreateSpreadsheet={handleCreateSpreadsheet}
                  onSelectTab={handleSelectTab}
                  onRefreshRows={handleRefreshSheet}
                  onRequestAddRow={requestAddRow}
                  onRequestEditRow={requestEditRow}
                  onRequestDeleteRow={requestDeleteRow}
                  onUploadRow={handleUploadSingleRow}
                  onRequestRetryAllFailed={requestRetryAllFailed}
                  onRequestSyncYoutubeToSheet={requestSyncYoutubeToSheet}
                  onRequestResetQueue={requestResetStudioQueue}
                />
              )}

              {activeTab === 'gemini-task' && (
                <GeminiTaskGuideView
                  settings={serverData.state.settings}
                  sheetInfo={sheetInfo}
                  onSaveSettings={(updates) => handleSaveSettings(updates)}
                />
              )}

              {activeTab === 'settings' && (
                <SettingsVaultView
                  settings={serverData.state.settings}
                  envStatus={serverData.envStatus}
                  rowCount={rows.length}
                  sheetTab={sheetInfo?.selectedTab || serverData.state.settings.sheet_tab}
                  onSaveSettings={(updates) => handleSaveSettings(updates)}
                  onRequestResetQueue={requestResetStudioQueue}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Mandatory Confirmation Dialog for all Google Sheets write/update/delete calls */}
      <ConfirmActionModal
        dialog={confirmDialog}
        busy={confirmBusy}
        onCancel={() => !confirmBusy && setConfirmDialog(null)}
        onProceed={() => void handleProceedConfirm()}
      />

      <OfflineIndicator />
    </div>
  );
}
