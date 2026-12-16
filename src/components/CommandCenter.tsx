import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  GitBranch,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ActivityLogEntry,
  ConnectedSheetInfo,
  EnvStatusSummary,
  QuotaSummary,
  SettingsConfig,
  SheetVideoRow,
} from '../types/automation';
import { auditSheetRowReadiness } from '../lib/sheetSchema';
import { formatApiFailureMessage, parseJsonSafe } from '../lib/safeFetch';

export interface GitHubRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  event: string;
  createdAt: string;
  htmlUrl: string;
  runNumber: number;
}

interface CommandCenterProps {
  isGoogleAuthed: boolean;
  googleUserEmail: string | null;
  isSigningIn: boolean;
  sheetInfo: ConnectedSheetInfo | null;
  rows: SheetVideoRow[];
  quota: QuotaSummary;
  settings: SettingsConfig;
  envStatus: EnvStatusSummary;
  logs: ActivityLogEntry[];
  lastDispatchAt: string | null;
  isSyncingSheet: boolean;
  isDispatching: boolean;
  githubRuns: GitHubRunSummary[];
  githubActionsUrl: string;
  githubRunsError: string | null;
  isLoadingRuns: boolean;
  onGoogleSignIn: () => void;
  onRefreshSheet: () => void;
  onRefreshGithubRuns: () => void;
  onDispatchUploader: (mode: 'check-only' | 'upload') => void;
  onClearLogs: () => void;
  onNavigateTab: (tab: 'overview' | 'sheet' | 'gemini-task' | 'settings') => void;
}

export default function CommandCenter({
  isGoogleAuthed,
  googleUserEmail,
  isSigningIn,
  sheetInfo,
  rows,
  quota,
  settings,
  envStatus,
  logs,
  lastDispatchAt,
  isSyncingSheet,
  isDispatching,
  githubRuns,
  githubActionsUrl,
  githubRunsError,
  isLoadingRuns,
  onGoogleSignIn,
  onRefreshSheet,
  onRefreshGithubRuns,
  onDispatchUploader,
  onClearLogs,
  onNavigateTab,
}: CommandCenterProps) {
  const readyRows = rows.filter((r) => r.status === 'Ready');
  const readyCount = readyRows.length;
  const readyWithVideoCount = readyRows.filter((r) => auditSheetRowReadiness(r).hasValidVideoUrl).length;
  const readyMissingVideoCount = readyCount - readyWithVideoCount;
  const scheduledOrLiveCount = rows.filter(
    (r) => r.status === 'Scheduled' || r.status === 'Published'
  ).length;
  const failedCount = rows.filter((r) => r.status === 'Failed').length;

  const p1Pct = Math.min(100, Math.round((quota.project1Used / quota.project1Limit) * 100));
  const p2Pct = Math.min(100, Math.round((quota.project2Used / quota.project2Limit) * 100));

  const readyRowsPreview = readyRows.slice(0, 5);

  const [selectedRunLog, setSelectedRunLog] = useState<{
    runId: number;
    runNumber: number;
    loading: boolean;
    failedStep?: string | null;
    lines: string[];
    error?: string;
  } | null>(null);

  async function handleInspectRunLog(run: GitHubRunSummary) {
    if (selectedRunLog?.runId === run.id && !selectedRunLog.loading) {
      setSelectedRunLog(null);
      return;
    }
    setSelectedRunLog({ runId: run.id, runNumber: run.runNumber, loading: true, lines: [] });
    try {
      const res = await fetch(`/api/github/runs/${run.id}/logs`);
      const parsed = await parseJsonSafe<{
        ok?: boolean;
        failedStep?: string | null;
        lines?: string[];
        error?: string;
      }>(res);
      if (!parsed.data) {
        setSelectedRunLog({
          runId: run.id,
          runNumber: run.runNumber,
          loading: false,
          lines: [],
          error: formatApiFailureMessage(parsed.status, parsed.rawText, 'Could not fetch run log.'),
        });
        return;
      }
      if (!parsed.ok || !parsed.data.ok) {
        setSelectedRunLog({
          runId: run.id,
          runNumber: run.runNumber,
          loading: false,
          lines: [],
          error: parsed.data.error || 'Could not load job logs.',
        });
        return;
      }
      setSelectedRunLog({
        runId: run.id,
        runNumber: run.runNumber,
        loading: false,
        failedStep: parsed.data.failedStep,
        lines: parsed.data.lines ?? [],
      });
    } catch (err) {
      setSelectedRunLog({
        runId: run.id,
        runNumber: run.runNumber,
        loading: false,
        lines: [],
        error: err instanceof Error ? err.message : 'Failed to load run logs.',
      });
    }
  }

  return (
    <div className="space-y-6">
      {/* Live KPI Summary Row — 100% computed from real Google Sheet rows (0 when empty) */}
      <section aria-label="Real-time queue metrics" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Ready to Upload</span>
            <FileSpreadsheet className="w-4 h-4 text-violet-400" aria-hidden="true" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-semibold tracking-tight text-zinc-100 tabular-nums">
              {readyCount}
            </span>
            <span className="text-xs text-zinc-500">rows in Sheet</span>
          </div>
          <div className="mt-3 text-xs text-zinc-500 truncate">
            {sheetInfo
              ? `Tab: ${sheetInfo.selectedTab}`
              : settings.spreadsheet_id
                ? `Linked Sheet: ${settings.spreadsheet_id.slice(0, 12)}…`
                : 'No Google Sheet connected'}
          </div>
        </div>

        <div className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Scheduled / Published</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-semibold tracking-tight text-zinc-100 tabular-nums">
              {scheduledOrLiveCount}
            </span>
            <span className="text-xs text-zinc-500">/ {rows.length} total</span>
          </div>
          <div className="mt-3 text-xs text-zinc-500">
            {failedCount > 0 ? (
              <span className="text-rose-400">{failedCount} failed row(s) need attention</span>
            ) : (
              <span>No upload errors in sheet</span>
            )}
          </div>
        </div>

        <div className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>YouTube Quota · Project 1</span>
            <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-100 tabular-nums">
              {quota.project1Used.toLocaleString()}
            </span>
            <span className="text-xs text-zinc-500 tabular-nums">/ 10,000 units</span>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full transition-all"
                style={{ width: `${p1Pct}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-zinc-500">
              <span>Uploads 1–6</span>
              <span className="tabular-nums">Planned: {quota.project1Planned.toLocaleString()}</span>
            </div>
          </div>
        </div>

        <div className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>YouTube Quota · Project 2</span>
            <ShieldCheck className="w-4 h-4 text-violet-400" aria-hidden="true" />
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight text-zinc-100 tabular-nums">
              {quota.project2Used.toLocaleString()}
            </span>
            <span className="text-xs text-zinc-500 tabular-nums">/ 10,000 units</span>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-violet-500 rounded-full transition-all"
                style={{ width: `${p2Pct}%` }}
              />
            </div>
            <div className="flex justify-between text-xs text-zinc-500">
              <span>Uploads 7–11+</span>
              <span className="tabular-nums">Planned: {quota.project2Planned.toLocaleString()}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Automation Workflow Bar */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-zinc-100">
              Gemini Tasks → Google Sheets → YouTube Auto-Uploader
            </h2>
            <p className="text-sm text-zinc-400">
              Your nightly Gemini Task generates videos & fills your Google Sheet. GitHub Actions uploads & schedules every &ldquo;Ready&rdquo; row at 07:37 AM IST daily.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {sheetInfo && (
              <button
                type="button"
                disabled={isSyncingSheet}
                onClick={onRefreshSheet}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200 disabled:opacity-50 transition-colors"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isSyncingSheet ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh Sheet</span>
              </button>
            )}
            <button
              type="button"
              disabled={isDispatching || !settings.spreadsheet_id}
              onClick={() => onDispatchUploader('check-only')}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-xs font-medium disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              <span>Run Self-Check</span>
            </button>
            <button
              type="button"
              disabled={isDispatching || !settings.spreadsheet_id}
              onClick={() => onDispatchUploader('upload')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Rocket className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isDispatching ? 'Dispatching Worker...' : 'Run Uploader Now'}</span>
            </button>
          </div>
        </div>

        {/* 3-Step Live Readiness Checklist */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-4 border-t border-zinc-800/80">
          <div className="p-4 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">1. Google Sheet Queue</span>
              <span
                className={`text-xs font-medium ${
                  sheetInfo ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {sheetInfo ? 'Connected' : 'Not Connected'}
              </span>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              {sheetInfo
                ? `${sheetInfo.spreadsheetTitle} (${rows.length} row${rows.length === 1 ? '' : 's'})`
                : isGoogleAuthed
                  ? `Signed in as ${googleUserEmail}. Ready to sync your video queue sheet.`
                  : settings.spreadsheet_id
                    ? `Sheet ${settings.spreadsheet_id.slice(0, 12)}… is linked. Sign in with Google to load live rows.`
                    : 'Sign in with Google to create or link your real Google Sheet.'}
            </p>
            <button
              type="button"
              onClick={() => onNavigateTab('sheet')}
              className="inline-flex items-center gap-1 text-xs font-medium text-violet-400 hover:text-violet-300"
            >
              <span>{sheetInfo ? 'Manage Sheet Rows' : 'Connect Google Sheet'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="p-4 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">2. Nightly Gemini Task</span>
              <Sparkles className="w-3.5 h-3.5 text-violet-400" aria-hidden="true" />
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Copy the exact 12-column prompt into your Gemini Subscription Scheduled Task so videos fill your sheet overnight.
            </p>
            <button
              type="button"
              onClick={() => onNavigateTab('gemini-task')}
              className="inline-flex items-center gap-1 text-xs font-medium text-violet-400 hover:text-violet-300"
            >
              <span>Open Gemini Task Prompt</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="p-4 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">3. YouTube & GitHub Secrets</span>
              <span
                className={`text-xs font-medium ${
                  envStatus.youtube_project_1_configured && envStatus.github_pat_configured
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }`}
              >
                {envStatus.youtube_project_1_configured ? 'YouTube Ready' : 'Setup Needed'}
              </span>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              {settings.github_owner && settings.github_repo
                ? `Repo: ${settings.github_owner}/${settings.github_repo}`
                : 'Configure your GitHub repository & Dual YouTube OAuth secrets.'}
            </p>
            <button
              type="button"
              onClick={() => onNavigateTab('settings')}
              className="inline-flex items-center gap-1 text-xs font-medium text-violet-400 hover:text-violet-300"
            >
              <span>Open Settings & Vault</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        {/* Live End-to-End Video Readiness & GitHub Actions Monitor */}
        <div className="pt-4 border-t border-zinc-800/80 grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-4 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200">
                Video File Readiness (Sheet Column G)
              </span>
              {sheetInfo && readyCount > 0 && readyMissingVideoCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-amber-400 font-medium">
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                  {readyMissingVideoCount} missing video link
                </span>
              ) : sheetInfo && readyWithVideoCount > 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {readyWithVideoCount}/{readyCount} playable
                </span>
              ) : sheetInfo ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  All caught up
                </span>
              ) : (
                <span className="text-xs text-zinc-500">Sign in to audit rows</span>
              )}
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              {sheetInfo
                ? readyMissingVideoCount > 0
                  ? `${readyMissingVideoCount} of ${readyCount} Ready rows do not have a real MP4 / Google Drive video URL yet. Open Sheet Queue and click Preview on any row to verify playback.`
                  : readyCount > 0
                    ? `All ${readyCount} Ready row(s) include video URLs. Open Sheet Queue → Preview to watch any video before upload.`
                    : 'No Ready rows yet. Connect your sheet or run your nightly Gemini Task.'
                : 'Sign in with Google to inspect every row’s video link, preview videos in-app, and confirm upload readiness.'}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-200">
                Live GitHub Actions Uploader Runs
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isLoadingRuns}
                  onClick={onRefreshGithubRuns}
                  className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isLoadingRuns ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Refresh</span>
                </button>
                {githubActionsUrl && (
                  <a
                    href={githubActionsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-violet-400 hover:text-violet-300"
                  >
                    <span>Actions</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            {githubRuns.length > 0 ? (
              <div className="space-y-2">
                <div className="space-y-1.5">
                  {githubRuns.slice(0, 3).map((run) => {
                    const tone =
                      run.conclusion === 'success'
                        ? 'text-emerald-400'
                        : run.conclusion === 'failure'
                          ? 'text-rose-400'
                          : 'text-amber-300';
                    const isOpen = selectedRunLog?.runId === run.id;
                    return (
                      <div
                        key={run.id}
                        className="flex items-center justify-between gap-2 text-xs px-2.5 py-1.5 rounded bg-[#121216] border border-zinc-800/80"
                      >
                        <a
                          href={run.htmlUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-zinc-300 hover:text-white truncate min-w-0 flex-1"
                        >
                          #{run.runNumber} · {run.event}
                        </a>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className={`font-medium ${tone}`}>
                            {run.conclusion || run.status}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleInspectRunLog(run)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-200"
                          >
                            <FileText className="w-3 h-3" aria-hidden="true" />
                            <span>{isOpen ? 'Hide' : 'Log'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {selectedRunLog && (
                  <div className="rounded-lg bg-[#050507] border border-zinc-800 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-zinc-200">
                        Run #{selectedRunLog.runNumber} Worker Report
                        {selectedRunLog.failedStep ? ` · Failed: ${selectedRunLog.failedStep}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedRunLog(null)}
                        className="text-zinc-400 hover:text-zinc-200"
                      >
                        Close
                      </button>
                    </div>
                    {selectedRunLog.loading ? (
                      <p className="text-[11px] text-zinc-400 font-mono">Loading live GitHub Actions log...</p>
                    ) : selectedRunLog.error ? (
                      <p className="text-[11px] text-rose-300 font-mono break-words">{selectedRunLog.error}</p>
                    ) : (
                      <pre className="text-[11px] leading-relaxed font-mono text-zinc-300 max-h-56 overflow-auto whitespace-pre-wrap break-words">
                        {selectedRunLog.lines.join('\n')}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                {githubRunsError || 'No GitHub Actions runs loaded yet. Open Actions to view live Self-Check reports.'}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Bottom Split: Ready Queue Preview + Real Activity Log */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Ready Videos Waiting for Upload */}
        <section className="lg:col-span-7 bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between pb-3.5 border-b border-zinc-800/80">
            <div>
              <h3 className="text-sm font-semibold text-zinc-100">Next Videos Ready for Upload</h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Live rows from your Google Sheet marked as &ldquo;Ready&rdquo;
              </p>
            </div>
            {(sheetInfo || settings.spreadsheet_id) && (
              <a
                href={
                  sheetInfo?.spreadsheetUrl ||
                  `https://docs.google.com/spreadsheets/d/${encodeURIComponent(settings.spreadsheet_id)}/edit`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-100"
              >
                <span>Open Sheet</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>

          {readyRowsPreview.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4 space-y-2">
              <CalendarClock className="w-8 h-8 text-zinc-600" aria-hidden="true" />
              <p className="text-sm font-medium text-zinc-300">No &ldquo;Ready&rdquo; videos in queue</p>
              <p className="text-xs text-zinc-500 max-w-sm">
                {sheetInfo
                  ? 'Add a row in Sheet Queue or let your nightly Gemini Task fill tomorrow’s rows with Status = "Ready".'
                  : 'Connect your Google Sheet to view real pending videos here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/60 mt-2">
              {readyRowsPreview.map((row) => (
                <div
                  key={row.rowIndex}
                  className="py-3 flex items-center justify-between gap-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-zinc-100 truncate">
                      {row.title || '(Untitled row)'}
                    </div>
                    <div className="text-xs text-zinc-500 mt-0.5 flex items-center gap-2 font-mono">
                      <span>{row.dateIst}</span>
                      <span>·</span>
                      <span>{row.scheduledTimeIst} IST</span>
                      <span>·</span>
                      <span>{row.format === 'Full' ? '16:9 Full' : '9:16 Short'}</span>
                    </div>
                  </div>
                  <span className="shrink-0 px-2.5 py-1 rounded-md bg-violet-500/15 border border-violet-500/30 text-violet-300 text-xs font-medium">
                    Ready
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Real Activity Log (starts 100% empty — zero fake logs) */}
        <section className="lg:col-span-5 bg-[#121216] border border-zinc-800/80 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between pb-3.5 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-zinc-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-zinc-100">Activity Log</h3>
            </div>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={onClearLogs}
                className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-200"
              >
                <Trash2 className="w-3 h-3" aria-hidden="true" />
                <span>Clear</span>
              </button>
            )}
          </div>

          {lastDispatchAt && (
            <div className="mt-3 px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-400 font-mono">
              Last GitHub Dispatch: {new Date(lastDispatchAt).toLocaleString()}
            </div>
          )}

          {logs.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4">
              <p className="text-sm font-medium text-zinc-400">No events recorded yet</p>
              <p className="text-xs text-zinc-500 mt-1">
                Real Google Sheets syncs, YouTube checks, and GitHub dispatches appear here.
              </p>
            </div>
          ) : (
            <div className="mt-3 space-y-2 max-h-[280px] overflow-y-auto pr-1 font-mono text-xs">
              {[...logs].reverse().map((entry) => (
                <div
                  key={entry.id}
                  className="p-2.5 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span className="uppercase">{entry.source}</span>
                    <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <p
                    className={
                      entry.level === 'error'
                        ? 'text-rose-300'
                        : entry.level === 'success'
                          ? 'text-emerald-300'
                          : entry.level === 'warn'
                            ? 'text-amber-300'
                            : 'text-zinc-300'
                    }
                  >
                    {entry.message}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
