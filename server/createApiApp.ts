import 'dotenv/config';
import express from 'express';
import {
  appendActivityLog,
  dispatchSheetUploaderWorkflow,
  getEnvStatus,
  loadAutomationState,
  saveAutomationState,
} from './stateStore.js';
import {
  checkYoutubeVideoStatuses,
  fetchConnectedChannel,
} from './youtubeService.js';
import {
  appendRowWithServiceAccount,
  batchUpdateStatusesWithServiceAccount,
  clearAllRowsWithServiceAccount,
  clearRowWithServiceAccount,
  readSpreadsheetWithServiceAccount,
  updateRowWithServiceAccount,
} from './serviceAccountSheets.js';
import {
  extractSpreadsheetId,
  formatIstDateString,
  isValidGitHubSlug,
  normalizeStatus,
  validateSheetRowInput,
} from '../src/lib/sheetSchema.js';
import type { SheetRowStatus, SheetVideoRowInput } from '../src/types/automation.js';

/**
 * Shared Express API app used by both:
 *  - Vercel Serverless Function (`api/index.ts`, no app.listen)
 *  - Local / Node.js Server (`server.ts`, listens on PORT 3000 with Vite middleware)
 */
export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // =========================================================================
  // 1. STATUS & CONFIGURATION API (/api/status, /api/settings, /api/logs)
  // =========================================================================
  app.get('/api/status', (_req, res) => {
    try {
      const state = loadAutomationState();
      const envStatus = getEnvStatus();
      res.json({
        state,
        envStatus,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load automation settings.',
      });
    }
  });

  app.get('/api/sheets/read', async (req, res) => {
    const state = loadAutomationState();
    const envStatus = getEnvStatus();
    if (!envStatus.google_service_account_configured) {
      return res.json({
        ok: false,
        configured: false,
        error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not configured in server environment variables.',
      });
    }

    const requestedId =
      typeof req.query.spreadsheetId === 'string' && req.query.spreadsheetId.trim()
        ? req.query.spreadsheetId.trim()
        : state.settings.spreadsheet_id;
    const requestedTab =
      typeof req.query.tab === 'string' && req.query.tab.trim()
        ? req.query.tab.trim()
        : state.settings.sheet_tab;

    if (!requestedId) {
      return res.status(400).json({ ok: false, configured: true, error: 'No Google Sheet ID configured.' });
    }

    try {
      const result = await readSpreadsheetWithServiceAccount(requestedId, requestedTab);
      return res.json({
        ok: true,
        configured: true,
        sheetInfo: result.sheetInfo,
        rows: result.rows,
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        configured: true,
        error: err instanceof Error ? err.message : 'Failed to read Google Sheet via Service Account.',
      });
    }
  });

  app.post('/api/sheets/mutate', async (req, res) => {
    const state = loadAutomationState();
    const envStatus = getEnvStatus();
    if (!envStatus.google_service_account_configured) {
      return res.status(400).json({
        ok: false,
        configured: false,
        error: 'GOOGLE_SERVICE_ACCOUNT_JSON is not configured in server environment variables.',
      });
    }

    const body = req.body ?? {};
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const rawSpreadsheetId =
      typeof body.spreadsheetId === 'string' && body.spreadsheetId.trim()
        ? body.spreadsheetId.trim()
        : state.settings.spreadsheet_id;
    const spreadsheetId = extractSpreadsheetId(rawSpreadsheetId);
    const sheetTab =
      typeof body.sheetTab === 'string' && body.sheetTab.trim()
        ? body.sheetTab.trim().slice(0, 80)
        : state.settings.sheet_tab || 'VideoQueue';

    if (!spreadsheetId) {
      return res.status(400).json({ ok: false, error: 'Invalid or missing Google Spreadsheet ID.' });
    }

    const sanitizeRowInput = (raw: unknown): SheetVideoRowInput | null => {
      if (!raw || typeof raw !== 'object') return null;
      const obj = raw as Record<string, unknown>;
      return {
        rowId: String(obj.rowId ?? '').trim().slice(0, 60),
        dateIst: String(obj.dateIst ?? '').trim(),
        format: obj.format === 'Full' ? 'Full' : 'Short',
        title: String(obj.title ?? '').trim(),
        description: String(obj.description ?? '').trim().slice(0, 5000),
        tags: String(obj.tags ?? '').trim().slice(0, 500),
        videoUrl: String(obj.videoUrl ?? '').trim(),
        thumbnailUrl: String(obj.thumbnailUrl ?? '').trim(),
        scheduledTimeIst: String(obj.scheduledTimeIst ?? '').trim(),
        status: normalizeStatus(String(obj.status ?? 'Ready')),
        youtubeVideoId: String(obj.youtubeVideoId ?? '').trim().slice(0, 32),
        notes: String(obj.notes ?? '').trim().slice(0, 500),
      };
    };

    try {
      if (action === 'append') {
        const rowInput = sanitizeRowInput(body.row);
        if (!rowInput) return res.status(400).json({ ok: false, error: 'Row payload is required.' });
        const validationErr = validateSheetRowInput(rowInput);
        if (validationErr) return res.status(400).json({ ok: false, error: validationErr });
        await appendRowWithServiceAccount(spreadsheetId, sheetTab, rowInput);
      } else if (action === 'update') {
        const rowIndex = Number(body.rowIndex);
        if (!Number.isInteger(rowIndex) || rowIndex < 2 || rowIndex > 5000) {
          return res.status(400).json({ ok: false, error: 'Valid rowIndex (2–5000) is required.' });
        }
        const rowInput = sanitizeRowInput(body.row);
        if (!rowInput) return res.status(400).json({ ok: false, error: 'Row payload is required.' });
        const validationErr = validateSheetRowInput(rowInput);
        if (validationErr) return res.status(400).json({ ok: false, error: validationErr });
        await updateRowWithServiceAccount(spreadsheetId, sheetTab, rowIndex, rowInput);
      } else if (action === 'clear') {
        const rowIndex = Number(body.rowIndex);
        if (!Number.isInteger(rowIndex) || rowIndex < 2 || rowIndex > 5000) {
          return res.status(400).json({ ok: false, error: 'Valid rowIndex (2–5000) is required.' });
        }
        await clearRowWithServiceAccount(spreadsheetId, sheetTab, rowIndex);
      } else if (action === 'clearAll') {
        await clearAllRowsWithServiceAccount(spreadsheetId, sheetTab);
      } else if (action === 'batchStatus') {
        const rawUpdates = Array.isArray(body.updates) ? body.updates : [];
        const validUpdates: Array<{ rowIndex: number; status: SheetRowStatus }> = [];
        for (const item of rawUpdates.slice(0, 100)) {
          const rowIndex = Number((item as { rowIndex?: unknown })?.rowIndex);
          if (!Number.isInteger(rowIndex) || rowIndex < 2 || rowIndex > 5000) continue;
          const status = normalizeStatus(String((item as { status?: unknown })?.status ?? ''));
          validUpdates.push({ rowIndex, status });
        }
        if (validUpdates.length === 0) {
          return res.status(400).json({ ok: false, error: 'At least one valid row status update is required.' });
        }
        await batchUpdateStatusesWithServiceAccount(spreadsheetId, sheetTab, validUpdates);
      } else {
        return res.status(400).json({ ok: false, error: 'Unsupported sheet mutation action.' });
      }

      const refreshed = await readSpreadsheetWithServiceAccount(spreadsheetId, sheetTab);
      return res.json({
        ok: true,
        sheetInfo: refreshed.sheetInfo,
        rows: refreshed.rows,
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update Google Sheet via Service Account.',
      });
    }
  });

  app.patch('/api/settings', (req, res) => {
    const state = loadAutomationState();
    const body = req.body ?? {};

    const nextGithubOwner =
      typeof body.github_owner === 'string' ? body.github_owner.trim() : state.settings.github_owner;
    const nextGithubRepo =
      typeof body.github_repo === 'string' ? body.github_repo.trim() : state.settings.github_repo;

    if (nextGithubOwner && !isValidGitHubSlug(nextGithubOwner)) {
      return res.status(400).json({ error: 'GitHub owner contains invalid characters.' });
    }
    if (nextGithubRepo && !isValidGitHubSlug(nextGithubRepo)) {
      return res.status(400).json({ error: 'GitHub repository name contains invalid characters.' });
    }

    let nextSheetId = state.settings.spreadsheet_id;
    if (typeof body.spreadsheet_id === 'string') {
      const trimmed = body.spreadsheet_id.trim();
      if (!trimmed) {
        nextSheetId = '';
      } else {
        const extracted = extractSpreadsheetId(trimmed);
        if (!extracted) {
          return res.status(400).json({ error: 'Invalid Google Spreadsheet ID or URL.' });
        }
        nextSheetId = extracted;
      }
    }

    const slotsInput = Array.isArray(body.publish_slots_ist)
      ? body.publish_slots_ist
      : state.settings.publish_slots_ist;
    const validSlots =
      slotsInput.length === 11 &&
      slotsInput.every((s: unknown) => typeof s === 'string' && /^\d{2}:\d{2}$/.test(s))
        ? slotsInput
        : state.settings.publish_slots_ist;

    const nextSettings = {
      ...state.settings,
      spreadsheet_id: nextSheetId,
      spreadsheet_title:
        typeof body.spreadsheet_title === 'string'
          ? body.spreadsheet_title.trim().slice(0, 140)
          : state.settings.spreadsheet_title,
      sheet_tab:
        typeof body.sheet_tab === 'string' && body.sheet_tab.trim()
          ? body.sheet_tab.trim().slice(0, 80)
          : state.settings.sheet_tab,
      channel_niche:
        typeof body.channel_niche === 'string'
          ? body.channel_niche.trim().slice(0, 120)
          : state.settings.channel_niche,
      channel_language:
        typeof body.channel_language === 'string' && body.channel_language.trim()
          ? body.channel_language.trim().slice(0, 60)
          : state.settings.channel_language,
      daily_shorts_target:
        typeof body.daily_shorts_target === 'number' &&
        body.daily_shorts_target >= 0 &&
        body.daily_shorts_target <= 20
          ? Math.round(body.daily_shorts_target)
          : state.settings.daily_shorts_target,
      daily_full_target:
        typeof body.daily_full_target === 'number' &&
        body.daily_full_target >= 0 &&
        body.daily_full_target <= 5
          ? Math.round(body.daily_full_target)
          : state.settings.daily_full_target,
      github_owner: nextGithubOwner,
      github_repo: nextGithubRepo,
      github_branch:
        typeof body.github_branch === 'string' && isValidGitHubSlug(body.github_branch.trim())
          ? body.github_branch.trim()
          : state.settings.github_branch,
      youtube_client_1_id:
        typeof body.youtube_client_1_id === 'string'
          ? body.youtube_client_1_id.trim()
          : state.settings.youtube_client_1_id,
      youtube_client_2_id:
        typeof body.youtube_client_2_id === 'string'
          ? body.youtube_client_2_id.trim()
          : state.settings.youtube_client_2_id,
      publish_slots_ist: validSlots,
    };

    const nextState = saveAutomationState({
      ...state,
      settings: nextSettings,
    });

    if (body.silent !== true) {
      appendActivityLog('settings', 'info', 'Saved studio configuration.');
    }

    return res.json({
      settings: nextState.settings,
      state: loadAutomationState(),
    });
  });

  app.post('/api/logs', (req, res) => {
    const allowedSources = ['sheets', 'youtube', 'github', 'settings'] as const;
    const allowedLevels = ['info', 'success', 'warn', 'error'] as const;
    const source = allowedSources.includes(req.body?.source) ? req.body.source : 'sheets';
    const level = allowedLevels.includes(req.body?.level) ? req.body.level : 'info';
    const message = String(req.body?.message ?? '').trim().slice(0, 300);

    if (!message) {
      return res.status(400).json({ error: 'Log message is required.' });
    }

    const updated = appendActivityLog(source, level, message);
    return res.status(201).json({ logs: updated.logs });
  });

  app.delete('/api/logs', (_req, res) => {
    const state = loadAutomationState();
    const next = saveAutomationState({ ...state, logs: [] });
    return res.json({ logs: next.logs });
  });

  app.post('/api/reset', (_req, res) => {
    const state = loadAutomationState();
    const next = saveAutomationState({
      ...state,
      logs: [],
      last_dispatch_at: null,
      last_dispatch_status: null,
    });
    return res.json({ ok: true, state: next });
  });

  // =========================================================================
  // 2. REAL GITHUB ACTIONS UPLOADER DISPATCH (/api/trigger)
  // =========================================================================
  app.post('/api/trigger', async (req, res) => {
    const state = loadAutomationState();
    const spreadsheetId =
      (typeof req.body?.spreadsheetId === 'string' && extractSpreadsheetId(req.body.spreadsheetId)) ||
      state.settings.spreadsheet_id;
    const sheetTab =
      (typeof req.body?.sheetTab === 'string' && req.body.sheetTab.trim()) ||
      state.settings.sheet_tab ||
      'VideoQueue';

    const mode = req.body?.mode === 'check-only' ? 'check-only' : 'upload';
    const rawRowIndex = Number(req.body?.targetRowIndex);
    const targetRowIndex =
      Number.isInteger(rawRowIndex) && rawRowIndex >= 2 && rawRowIndex <= 5000
        ? rawRowIndex
        : undefined;

    if (!spreadsheetId) {
      return res.status(400).json({
        error: 'Connect or create a Google Sheet first before dispatching the YouTube Uploader.',
      });
    }

    const dispatchRes = await dispatchSheetUploaderWorkflow(
      state.settings.github_owner,
      state.settings.github_repo,
      {
        triggered_by: 'dashboard',
        mode,
        date_ist: formatIstDateString(),
        spreadsheet_id: spreadsheetId,
        sheet_tab: sheetTab,
        ...(targetRowIndex ? { target_row_index: String(targetRowIndex) } : {}),
      }
    );

    if (!dispatchRes.ok) {
      appendActivityLog('github', 'error', dispatchRes.detail);
      return res
        .status(dispatchRes.status >= 400 ? dispatchRes.status : 500)
        .json({ error: dispatchRes.detail });
    }

    const actionLabel =
      mode === 'check-only'
        ? 'Self-Check'
        : targetRowIndex
          ? `Single-Row Upload (Row #${targetRowIndex})`
          : 'Live Upload';

    const updated = saveAutomationState({
      ...loadAutomationState(),
      last_dispatch_at: new Date().toISOString(),
      last_dispatch_status: `${actionLabel} — ${dispatchRes.detail}`,
    });
    appendActivityLog(
      'github',
      'success',
      `Dispatched ${actionLabel} to ${state.settings.github_owner}/${state.settings.github_repo}.`
    );

    return res.json({
      ok: true,
      mode,
      targetRowIndex: targetRowIndex ?? null,
      message:
        mode === 'check-only'
          ? `Dispatched Full System Self-Check on ${state.settings.github_owner}/${state.settings.github_repo}.`
          : targetRowIndex
            ? `Dispatched YouTube upload for Row #${targetRowIndex}.`
            : dispatchRes.detail,
      last_dispatch_at: updated.last_dispatch_at,
    });
  });

  app.get('/api/cron', async (req, res) => {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (cronSecret && req.headers.authorization !== `Bearer ${cronSecret}`) {
      return res.status(401).json({ ok: false, error: 'Unauthorized cron call.' });
    }

    const state = loadAutomationState();
    const envStatus = getEnvStatus();
    const spreadsheetId = state.settings.spreadsheet_id;
    const sheetTab = state.settings.sheet_tab || 'VideoQueue';

    if (!spreadsheetId) {
      return res.status(400).json({ ok: false, error: 'No spreadsheet_id configured.' });
    }

    if (envStatus.google_service_account_configured) {
      try {
        const sheet = await readSpreadsheetWithServiceAccount(spreadsheetId, sheetTab);
        const readyCount = sheet.rows.filter((r) => r.status === 'Ready').length;
        if (readyCount === 0) {
          return res.json({
            ok: true,
            skipped: true,
            reason: `0 Ready rows found in "${sheet.sheetInfo.selectedTab}".`,
          });
        }
      } catch (err) {
        return res.status(502).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not inspect Sheet before cron dispatch.',
        });
      }
    }

    if (
      state.settings.github_owner &&
      state.settings.github_repo &&
      isValidGitHubSlug(state.settings.github_owner) &&
      isValidGitHubSlug(state.settings.github_repo)
    ) {
      try {
        const ghHeaders: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'KathaFlow-Studio',
        };
        if (process.env.GITHUB_PAT?.trim()) {
          ghHeaders.Authorization = `Bearer ${process.env.GITHUB_PAT.trim()}`;
        }
        const runsRes = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(state.settings.github_owner)}/${encodeURIComponent(state.settings.github_repo)}/actions/runs?per_page=3`,
          { headers: ghHeaders }
        );
        if (runsRes.ok) {
          const runsData = (await runsRes.json()) as {
            workflow_runs?: Array<{ status?: string }>;
          };
          const activeRun = (runsData.workflow_runs ?? []).find(
            (r) => r.status === 'queued' || r.status === 'in_progress' || r.status === 'waiting'
          );
          if (activeRun) {
            return res.json({
              ok: true,
              skipped: true,
              reason: `GitHub Actions uploader run is already ${activeRun.status}. Skipping duplicate trigger.`,
            });
          }
        }
      } catch {
        // Non-blocking fallback — workflow concurrency group still protects against overlap
      }
    }

    const dispatchRes = await dispatchSheetUploaderWorkflow(
      state.settings.github_owner,
      state.settings.github_repo,
      {
        triggered_by: 'vercel-cron',
        mode: 'upload',
        date_ist: formatIstDateString(),
        spreadsheet_id: spreadsheetId,
        sheet_tab: sheetTab,
      }
    );

    if (!dispatchRes.ok) {
      appendActivityLog('github', 'error', `Daily Vercel Cron failed: ${dispatchRes.detail}`);
      return res
        .status(dispatchRes.status >= 400 ? dispatchRes.status : 500)
        .json({ ok: false, error: dispatchRes.detail });
    }

    const updated = saveAutomationState({
      ...loadAutomationState(),
      last_dispatch_at: new Date().toISOString(),
      last_dispatch_status: `Daily Vercel Cron — ${dispatchRes.detail}`,
    });
    appendActivityLog(
      'github',
      'success',
      `Daily Vercel Cron dispatched uploader to ${state.settings.github_owner}/${state.settings.github_repo}.`
    );

    return res.json({
      ok: true,
      dispatched: true,
      message: dispatchRes.detail,
      last_dispatch_at: updated.last_dispatch_at,
    });
  });

  app.get('/api/github/runs', async (_req, res) => {
    const state = loadAutomationState();
    const { github_owner, github_repo } = state.settings;
    if (
      !github_owner ||
      !github_repo ||
      !isValidGitHubSlug(github_owner) ||
      !isValidGitHubSlug(github_repo)
    ) {
      return res.json({ ok: false, runs: [], error: 'GitHub owner/repo not configured.' });
    }

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'KathaFlow-Studio',
    };
    if (process.env.GITHUB_PAT?.trim()) {
      headers.Authorization = `Bearer ${process.env.GITHUB_PAT.trim()}`;
    }

    try {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}/actions/runs?per_page=4`;
      let r = await fetch(apiUrl, { headers });
      if (r.status === 401 && headers.Authorization) {
        const publicHeaders = {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'KathaFlow-Studio',
        };
        r = await fetch(apiUrl, { headers: publicHeaders });
      }
      if (!r.ok) {
        return res.json({
          ok: false,
          runs: [],
          repoUrl: `https://github.com/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}/actions`,
          error:
            r.status === 404 || r.status === 401
              ? 'Open GitHub Actions directly to view live Self-Check reports (or set a valid GITHUB_PAT in Vercel env vars).'
              : `GitHub API returned HTTP ${r.status}.`,
        });
      }
      const data = (await r.json()) as {
        workflow_runs?: Array<{
          id: number;
          name?: string;
          status?: string;
          conclusion?: string | null;
          event?: string;
          created_at?: string;
          html_url?: string;
          run_number?: number;
        }>;
      };
      const runs = (data.workflow_runs ?? []).map((run) => ({
        id: run.id,
        name: run.name || 'YouTube Auto-Uploader',
        status: run.status || 'unknown',
        conclusion: run.conclusion ?? null,
        event: run.event || 'manual',
        createdAt: run.created_at || '',
        htmlUrl: run.html_url || '',
        runNumber: run.run_number ?? 0,
      }));
      return res.json({
        ok: true,
        runs,
        repoUrl: `https://github.com/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}/actions`,
      });
    } catch (err) {
      return res.json({
        ok: false,
        runs: [],
        error: err instanceof Error ? err.message : 'Could not fetch GitHub Actions runs.',
      });
    }
  });

  app.get('/api/github/runs/:runId/logs', async (req, res) => {
    const state = loadAutomationState();
    const { github_owner, github_repo } = state.settings;
    const runId = String(req.params.runId || '').trim();
    if (!/^\d+$/.test(runId)) {
      return res.status(400).json({ ok: false, error: 'Invalid GitHub Actions run ID.' });
    }
    const token = process.env.GITHUB_PAT?.trim();
    if (!token) {
      return res.status(400).json({
        ok: false,
        error: 'GITHUB_PAT is required on server to read GitHub Actions job logs in-app.',
      });
    }
    if (!isValidGitHubSlug(github_owner) || !isValidGitHubSlug(github_repo)) {
      return res.status(400).json({ ok: false, error: 'GitHub owner/repo not configured.' });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'KathaFlow-Studio',
    };

    try {
      const jobsUrl = `https://api.github.com/repos/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}/actions/runs/${runId}/jobs`;
      const jobsRes = await fetch(jobsUrl, { headers });
      if (!jobsRes.ok) {
        return res.status(jobsRes.status).json({
          ok: false,
          error: `Could not list jobs for run #${runId} (HTTP ${jobsRes.status}).`,
        });
      }
      const jobsData = (await jobsRes.json()) as {
        jobs?: Array<{
          id: number;
          name?: string;
          status?: string;
          conclusion?: string | null;
          steps?: Array<{ name?: string; conclusion?: string | null }>;
        }>;
      };
      const job = jobsData.jobs?.[0];
      if (!job) {
        return res.json({ ok: true, lines: ['No jobs found for this run yet.'], failedStep: null });
      }
      const failedStep =
        job.steps?.find((s) => s.conclusion === 'failure')?.name || null;

      const logsUrl = `https://api.github.com/repos/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}/actions/jobs/${job.id}/logs`;
      const logsRes = await fetch(logsUrl, { headers, redirect: 'follow' });
      if (!logsRes.ok) {
        return res.json({
          ok: true,
          failedStep,
          lines: [
            `Job status: ${job.status || 'unknown'} (${job.conclusion || 'running'})`,
            failedStep ? `Failed step: ${failedStep}` : 'Logs will appear once the job finishes.',
          ],
        });
      }

      const rawText = await logsRes.text();
      const cleaned = rawText
        .split(/\r?\n/)
        .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/, '').trimEnd())
        .filter((line) => line.trim().length > 0);

      // Extract worker output / Self-Check report / Python errors
      const workerStartIdx = cleaned.findIndex(
        (l) =>
          l.includes('python3 worker/sheet_uploader.py') ||
          l.includes('[self-check]') ||
          l.includes('[sheet_uploader]') ||
          l.includes('KathaFlow YouTube Auto-Uploader')
      );
      const relevant =
        workerStartIdx >= 0
          ? cleaned
              .slice(workerStartIdx)
              .filter(
                (l) =>
                  !l.startsWith('Post job cleanup') &&
                  !l.startsWith('Cleaning up orphan') &&
                  !l.startsWith('##[group]') &&
                  !l.startsWith('##[endgroup]')
              )
              .slice(0, 65)
          : cleaned.slice(-45);

      return res.json({
        ok: true,
        jobName: job.name || 'upload-from-sheet',
        conclusion: job.conclusion ?? job.status ?? 'unknown',
        failedStep,
        lines: relevant.length > 0 ? relevant : ['No worker output lines captured yet.'],
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to load GitHub Actions logs.',
      });
    }
  });

  // =========================================================================
  // 3. GITHUB & YOUTUBE DATA API V3 LIVE ENDPOINTS
  // =========================================================================
  app.post('/api/health/github', async (_req, res) => {
    const state = loadAutomationState();
    const token = process.env.GITHUB_PAT;
    const { github_owner, github_repo } = state.settings;

    if (!token) {
      return res.status(400).json({
        ok: false,
        message: 'GITHUB_PAT is not set in server environment variables.',
      });
    }
    if (
      !github_owner ||
      !github_repo ||
      !isValidGitHubSlug(github_owner) ||
      !isValidGitHubSlug(github_repo)
    ) {
      return res.status(400).json({
        ok: false,
        message: 'Configure a valid GitHub Owner and Repository name first.',
      });
    }

    try {
      const r = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(github_owner)}/${encodeURIComponent(github_repo)}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'KathaFlow-Studio',
          },
        }
      );
      if (!r.ok) {
        return res.status(r.status).json({
          ok: false,
          message: `GitHub returned HTTP ${r.status}. Verify repo access and PAT workflow scope.`,
        });
      }
      const data = (await r.json()) as { full_name?: string; default_branch?: string };
      appendActivityLog('github', 'success', `Verified GitHub repo ${data.full_name}.`);
      return res.json({
        ok: true,
        message: `Connected to ${data.full_name} (branch: ${data.default_branch})`,
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        message: err instanceof Error ? err.message : 'GitHub health check failed.',
      });
    }
  });

  app.post('/api/youtube/test', async (_req, res) => {
    try {
      const [project1, project2] = await Promise.all([
        fetchConnectedChannel(1),
        fetchConnectedChannel(2),
      ]);
      const anyConnected = project1.connected || project2.connected;
      if (anyConnected) {
        appendActivityLog(
          'youtube',
          'success',
          `Verified YouTube Data API v3 connection (${project1.channelTitle || project2.channelTitle}).`
        );
      }
      return res.json({
        ok: anyConnected,
        project1,
        project2,
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'YouTube Data API v3 check failed.',
      });
    }
  });

  app.post('/api/youtube/check-videos', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.videoIds)
        ? req.body.videoIds.map((v: unknown) => String(v ?? ''))
        : [];
      const result = await checkYoutubeVideoStatuses(ids);
      appendActivityLog(
        'youtube',
        'success',
        `Checked ${result.checkedCount} uploaded video(s) via YouTube Data API v3 (Project ${result.usedProject}).`
      );
      return res.json({
        ok: true,
        ...result,
      });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'YouTube video status check failed.',
      });
    }
  });

  app.post('/api/instagram/test', async (_req, res) => {
    const igId = process.env.INSTAGRAM_ACCOUNT_ID?.trim();
    const igToken = process.env.INSTAGRAM_ACCESS_TOKEN?.trim();

    if (!igId || !igToken) {
      return res.status(400).json({
        ok: false,
        error:
          'Set INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN in Vercel/server env vars (and GitHub Repository Secrets for auto-posting).',
      });
    }

    if (!/^\d{5,30}$/.test(igId)) {
      return res.status(400).json({
        ok: false,
        error: 'INSTAGRAM_ACCOUNT_ID must be your numeric Instagram Business Account ID (e.g. 1784...).',
      });
    }

    try {
      const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(igId)}?fields=id,username,name,followers_count`;
      const r = await fetch(url, {
        headers: { Authorization: `Bearer ${igToken}` },
      });
      const data = (await r.json()) as {
        id?: string;
        username?: string;
        name?: string;
        followers_count?: number;
        error?: { message?: string };
      };
      if (!r.ok || data.error) {
        return res.status(400).json({
          ok: false,
          error: data.error?.message || `Instagram Graph API returned HTTP ${r.status}.`,
        });
      }
      const handle = data.username ? `@${data.username}` : data.name || igId;
      appendActivityLog('settings', 'success', `Verified Instagram Reels account ${handle}.`);
      return res.json({
        ok: true,
        id: data.id || igId,
        username: data.username || null,
        name: data.name || null,
        message: `Connected to Instagram Reels: ${handle}${
          typeof data.followers_count === 'number'
            ? ` (${data.followers_count.toLocaleString()} followers)`
            : ''
        }`,
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Instagram Graph API test failed.',
      });
    }
  });

  // =========================================================================
  // 4. DUAL YOUTUBE OAUTH2 REFRESH TOKEN GENERATOR HELPER (/api/oauth)
  // =========================================================================
  app.get('/api/oauth', (req, res) => {
    const project = req.query.project === '2' ? 2 : 1;
    const state = loadAutomationState();
    const clientId =
      (typeof req.query.clientId === 'string' && req.query.clientId.trim()) ||
      (project === 1
        ? process.env.YOUTUBE_CLIENT_1_ID || state.settings.youtube_client_1_id
        : process.env.YOUTUBE_CLIENT_2_ID || state.settings.youtube_client_2_id);

    if (!clientId) {
      return res.status(400).json({
        error: `Enter YouTube Project ${project} OAuth Client ID (or set YOUTUBE_CLIENT_${project}_ID in server secrets).`,
      });
    }

    const baseUrl =
      process.env.APP_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : `${req.protocol}://${req.get('host')}`);
    const redirectUri =
      typeof req.query.redirectUri === 'string' && /^https?:\/\//i.test(req.query.redirectUri)
        ? req.query.redirectUri
        : `${baseUrl.replace(/\/$/, '')}/api/oauth/callback`;

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube',
      state: `youtube_project_${project}`,
    });

    return res.json({
      project,
      redirectUri,
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    });
  });

  app.post('/api/oauth', async (req, res) => {
    const project = req.body?.project === 2 ? 2 : 1;
    const code = String(req.body?.code ?? '').trim();
    const redirectUri = String(req.body?.redirectUri ?? '').trim();

    if (!code) {
      return res.status(400).json({ error: 'Authorization code is required.' });
    }

    const state = loadAutomationState();
    const clientId =
      project === 1
        ? process.env.YOUTUBE_CLIENT_1_ID || state.settings.youtube_client_1_id
        : process.env.YOUTUBE_CLIENT_2_ID || state.settings.youtube_client_2_id;
    const clientSecret =
      project === 1
        ? process.env.YOUTUBE_CLIENT_1_SECRET
        : process.env.YOUTUBE_CLIENT_2_SECRET;

    if (!clientId || !clientSecret) {
      return res.status(400).json({
        error: `YOUTUBE_CLIENT_${project}_ID and YOUTUBE_CLIENT_${project}_SECRET must be set in server secrets before exchanging codes.`,
      });
    }

    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });

      const payload = (await tokenRes.json()) as {
        refresh_token?: string;
        scope?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenRes.ok || payload.error) {
        return res.status(400).json({
          error: payload.error_description || payload.error || 'OAuth token exchange failed.',
        });
      }

      return res.json({
        ok: true,
        project,
        envKey: `YOUTUBE_CLIENT_${project}_REFRESH_TOKEN`,
        refresh_token: payload.refresh_token || null,
        scope: payload.scope || '',
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'OAuth exchange failed.',
      });
    }
  });

  app.get('/api/oauth/callback', (req, res) => {
    const rawCode = typeof req.query.code === 'string' ? req.query.code : '';
    const rawState = typeof req.query.state === 'string' ? req.query.state : '';
    const escapeHtml = (str: string) =>
      str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>YouTube OAuth Authorization Code</title></head>
<body style="background:#09090b;color:#f4f4f5;font-family:system-ui,sans-serif;padding:40px;max-width:640px;margin:0 auto;">
  <h1 style="font-size:20px;margin-bottom:12px;">YouTube OAuth Code Received (${escapeHtml(rawState) || 'project'})</h1>
  <p style="color:#a1a1aa;font-size:14px;margin-bottom:16px;">Copy the code below and paste it into Step 2 of the YouTube OAuth Helper in Settings &amp; API Vault.</p>
  <pre style="background:#121216;border:1px solid #27272a;padding:16px;border-radius:8px;overflow:auto;font-size:13px;color:#fde047;">${escapeHtml(rawCode) || 'No code parameter found in callback URL.'}</pre>
</body>
</html>`);
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error.';
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: message });
    }
  });

  return app;
}
