import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Edit3,
  ExternalLink,
  FilePlus2,
  FileSpreadsheet,
  Film,
  Image as ImageIcon,
  Link2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
  Youtube,
} from 'lucide-react';
import type {
  ConnectedSheetInfo,
  SheetRowStatus,
  SheetVideoFormat,
  SheetVideoRow,
  SheetVideoRowInput,
} from '../types/automation';
import {
  assignYoutubeProjectForSheetRows,
  extractSpreadsheetId,
  formatIstDateString,
  toDirectPreviewImageUrl,
  validateSheetRowInput,
} from '../lib/sheetSchema';
import GoogleSignInButton from './GoogleSignInButton';
import VideoPreviewModal from './VideoPreviewModal';

interface SheetQueueViewProps {
  isGoogleAuthed: boolean;
  hasServerSheetBridge: boolean;
  isSigningIn: boolean;
  sheetInfo: ConnectedSheetInfo | null;
  savedSpreadsheetId: string;
  rows: SheetVideoRow[];
  isLoadingSheet: boolean;
  isCreatingSheet: boolean;
  isSyncingYoutube: boolean;
  isDispatching: boolean;
  onGoogleSignIn: () => void;
  onConnectSpreadsheet: (spreadsheetId: string) => Promise<void>;
  onCreateSpreadsheet: (title: string) => Promise<void>;
  onSelectTab: (tabName: string) => Promise<void>;
  onRefreshRows: () => Promise<void>;
  onRequestAddRow: (row: SheetVideoRowInput) => void;
  onRequestEditRow: (rowIndex: number, row: SheetVideoRowInput) => void;
  onRequestDeleteRow: (row: SheetVideoRow) => void;
  onUploadRow: (row: SheetVideoRow) => void;
  onRequestRetryAllFailed: () => void;
  onRequestSyncYoutubeToSheet: () => Promise<void>;
  onRequestResetQueue: () => void;
}

const STATUS_BADGE: Record<SheetRowStatus, string> = {
  Ready: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  Uploading: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  Scheduled: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  Published: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  Failed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  Paused: 'bg-zinc-800 text-zinc-400 border-zinc-700',
};

function makeBlankRow(nextNumber: number): SheetVideoRowInput {
  return {
    rowId: `VID-${String(nextNumber).padStart(3, '0')}`,
    dateIst: formatIstDateString(),
    format: 'Short',
    title: '',
    description: '',
    tags: '',
    videoUrl: '',
    thumbnailUrl: '',
    scheduledTimeIst: '09:00',
    status: 'Ready',
    youtubeVideoId: '',
    notes: '',
  };
}

export default function SheetQueueView({
  isGoogleAuthed,
  hasServerSheetBridge,
  isSigningIn,
  sheetInfo,
  savedSpreadsheetId,
  rows,
  isLoadingSheet,
  isCreatingSheet,
  isSyncingYoutube,
  isDispatching,
  onGoogleSignIn,
  onConnectSpreadsheet,
  onCreateSpreadsheet,
  onSelectTab,
  onRefreshRows,
  onRequestAddRow,
  onRequestEditRow,
  onRequestDeleteRow,
  onUploadRow,
  onRequestRetryAllFailed,
  onRequestSyncYoutubeToSheet,
  onRequestResetQueue,
}: SheetQueueViewProps) {
  const [sheetInput, setSheetInput] = useState(savedSpreadsheetId || '');
  const [newSheetTitle, setNewSheetTitle] = useState('KathaFlow YouTube Automation Queue');
  const [connectError, setConnectError] = useState<string | null>(null);

  useEffect(() => {
    if (savedSpreadsheetId && !sheetInput) {
      setSheetInput(savedSpreadsheetId);
    }
  }, [savedSpreadsheetId, sheetInput]);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | SheetRowStatus>('ALL');
  const [formatFilter, setFormatFilter] = useState<'ALL' | SheetVideoFormat>('ALL');

  // Row editor modal & video preview modal
  const [editorMode, setEditorMode] = useState<'closed' | 'add' | 'edit'>('closed');
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);
  const [formDraft, setFormDraft] = useState<SheetVideoRowInput>(() => makeBlankRow(1));
  const [formError, setFormError] = useState<string | null>(null);
  const [previewRow, setPreviewRow] = useState<SheetVideoRow | null>(null);

  const projectMap = useMemo(() => assignYoutubeProjectForSheetRows(rows), [rows]);

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (formatFilter !== 'ALL' && r.format !== formatFilter) return false;
      return true;
    });
  }, [rows, statusFilter, formatFilter]);

  async function handleConnectSubmit(e: FormEvent) {
    e.preventDefault();
    setConnectError(null);
    const extracted = extractSpreadsheetId(sheetInput);
    if (!extracted) {
      setConnectError('Paste a valid Google Sheets URL or Spreadsheet ID.');
      return;
    }
    try {
      await onConnectSpreadsheet(extracted);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Could not open spreadsheet.');
    }
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setConnectError(null);
    try {
      await onCreateSpreadsheet(newSheetTitle);
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Could not create Google Sheet.');
    }
  }

  function openAddModal() {
    setFormDraft(makeBlankRow(rows.length + 1));
    setEditingRowIndex(null);
    setFormError(null);
    setEditorMode('add');
  }

  function openEditModal(row: SheetVideoRow) {
    setFormDraft({
      rowId: row.rowId,
      dateIst: row.dateIst,
      format: row.format,
      title: row.title,
      description: row.description,
      tags: row.tags,
      videoUrl: row.videoUrl,
      thumbnailUrl: row.thumbnailUrl,
      scheduledTimeIst: row.scheduledTimeIst,
      status: row.status,
      youtubeVideoId: row.youtubeVideoId,
      notes: row.notes,
    });
    setEditingRowIndex(row.rowIndex);
    setFormError(null);
    setEditorMode('edit');
  }

  function handleEditorSubmit(e: FormEvent) {
    e.preventDefault();
    const validationErr = validateSheetRowInput(formDraft);
    if (validationErr) {
      setFormError(validationErr);
      return;
    }
    setEditorMode('closed');
    if (editorMode === 'add') {
      onRequestAddRow(formDraft);
    } else if (editingRowIndex !== null) {
      onRequestEditRow(editingRowIndex, formDraft);
    }
  }

  if (!isGoogleAuthed && !sheetInfo) {
    return (
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-8 text-center max-w-xl mx-auto space-y-4">
        <div className="w-12 h-12 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center mx-auto">
          <FileSpreadsheet className="w-6 h-6 text-violet-400" aria-hidden="true" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-lg font-semibold text-zinc-100">Connect Your Google Sheet</h2>
          <p className="text-sm text-zinc-400 leading-relaxed">
            Sign in with Google to auto-load your linked automation spreadsheet or create a new 12-column queue. Zero demo data is stored here—everything syncs directly with your live Google Sheet.
          </p>
        </div>
        {savedSpreadsheetId && (
          <div className="px-3.5 py-2.5 rounded-lg bg-[#09090b] border border-zinc-800 text-xs flex flex-wrap items-center justify-between gap-2 text-left">
            <div className="min-w-0">
              <div className="text-zinc-500">Pre-linked Google Sheet ID (auto-loads on sign-in)</div>
              <div className="font-mono text-zinc-200 truncate">{savedSpreadsheetId}</div>
            </div>
            <a
              href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(savedSpreadsheetId)}/edit`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-violet-400 hover:text-violet-300 shrink-0"
            >
              <span>Open Sheet</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
        )}
        <div className="pt-2 flex justify-center">
          <GoogleSignInButton
            onClick={onGoogleSignIn}
            disabled={isSigningIn}
            label={isSigningIn ? 'Signing in...' : 'Sign in with Google'}
          />
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {!isGoogleAuthed && !hasServerSheetBridge && sheetInfo && (
        <div className="bg-[#121216] border border-amber-500/30 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs text-zinc-300 leading-relaxed">
            <span className="font-semibold text-amber-300">Read &amp; Upload mode active:</span>{' '}
            Your {rows.length} rows are loaded so you can preview videos and click <strong>Upload</strong> immediately. Reconnect Google Sheets (1 tap) only when you want to edit, add, or delete rows in the Sheet.
          </div>
          <button
            type="button"
            disabled={isSigningIn}
            onClick={onGoogleSignIn}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-100 shrink-0 disabled:opacity-50"
          >
            {isSigningIn ? 'Connecting...' : 'Reconnect Sheets (1 tap)'}
          </button>
        </div>
      )}

      {/* Sheet Connector / Creator Card */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">
              {sheetInfo ? sheetInfo.spreadsheetTitle : 'Link or Create Automation Google Sheet'}
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              {sheetInfo
                ? `Spreadsheet ID: ${sheetInfo.spreadsheetId} · Last synced: ${sheetInfo.lastSyncedAt ? new Date(sheetInfo.lastSyncedAt).toLocaleTimeString() : 'just now'}`
                : 'Connect an existing Google Sheet URL/ID or generate a clean formatted 12-column template sheet in one click.'}
            </p>
          </div>

          {sheetInfo && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href={sheetInfo.spreadsheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200"
              >
                <span>Open in Google Sheets</span>
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
              <button
                type="button"
                disabled={isSyncingYoutube || rows.every((r) => !r.youtubeVideoId)}
                onClick={() => void onRequestSyncYoutubeToSheet()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 disabled:opacity-50"
              >
                <Youtube className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />
                <span>{isSyncingYoutube ? 'Checking YouTube...' : 'Sync YouTube Statuses'}</span>
              </button>
              <button
                type="button"
                disabled={isLoadingSheet}
                onClick={() => void onRefreshRows()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-200 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSheet ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Refresh</span>
              </button>
              {rows.some((r) => r.status === 'Failed') && (
                <button
                  type="button"
                  disabled={isDispatching}
                  onClick={onRequestRetryAllFailed}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/40 text-amber-200 text-xs font-semibold disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    Retry {rows.filter((r) => r.status === 'Failed').length} Failed
                  </span>
                </button>
              )}
              {rows.length > 0 && (
                <button
                  type="button"
                  disabled={isLoadingSheet || isDispatching}
                  onClick={onRequestResetQueue}
                  aria-label="Reset entire video queue for a fresh start"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-200 text-xs font-medium disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reset Queue</span>
                </button>
              )}
              <button
                type="button"
                onClick={openAddModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Add Video Row</span>
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-3 border-t border-zinc-800/80">
          <form onSubmit={handleConnectSubmit} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              aria-label="Google Sheets URL or Spreadsheet ID"
              value={sheetInput}
              onChange={(e) => setSheetInput(e.target.value)}
              placeholder="Paste Google Sheet URL or Spreadsheet ID..."
              className="flex-1 px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
            />
            <button
              type="submit"
              disabled={isLoadingSheet}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-100 disabled:opacity-50 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              <span>{isLoadingSheet ? 'Loading...' : 'Connect Sheet'}</span>
            </button>
          </form>

          <form onSubmit={handleCreateSubmit} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              aria-label="New Google Sheet title"
              value={newSheetTitle}
              onChange={(e) => setNewSheetTitle(e.target.value)}
              placeholder="New spreadsheet title..."
              className="flex-1 px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
            />
            <button
              type="submit"
              disabled={isCreatingSheet}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isCreatingSheet ? 'Creating...' : 'Create Template Sheet'}</span>
            </button>
          </form>
        </div>

        {connectError && (
          <p role="alert" className="text-xs text-rose-400">
            {connectError}
          </p>
        )}

        {/* Dynamic Tab Selector & Filters */}
        {sheetInfo && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800/80">
            <div className="flex items-center gap-2">
              <label htmlFor="sheet-tab-select" className="text-xs text-zinc-400">
                Worksheet Tab:
              </label>
              <select
                id="sheet-tab-select"
                value={sheetInfo.selectedTab}
                onChange={(e) => void onSelectTab(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
              >
                {sheetInfo.availableTabs.map((tab) => (
                  <option key={tab} value={tab}>
                    {tab}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by format"
                value={formatFilter}
                onChange={(e) => setFormatFilter(e.target.value as 'ALL' | SheetVideoFormat)}
                className="px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-violet-500"
              >
                <option value="ALL">All Formats</option>
                <option value="Short">9:16 Shorts</option>
                <option value="Full">16:9 Full</option>
              </select>

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | SheetRowStatus)}
                className="px-2.5 py-1.5 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-violet-500"
              >
                <option value="ALL">All Statuses</option>
                <option value="Ready">Ready</option>
                <option value="Uploading">Uploading</option>
                <option value="Scheduled">Scheduled</option>
                <option value="Published">Published</option>
                <option value="Failed">Failed</option>
                <option value="Paused">Paused</option>
              </select>
            </div>
          </div>
        )}
      </section>

      {/* Live Google Sheet Table */}
      {sheetInfo && (
        <section className="bg-[#121216] border border-zinc-800/80 rounded-xl overflow-hidden">
          {filteredRows.length === 0 ? (
            <div className="py-14 px-6 text-center space-y-3">
              <Film className="w-8 h-8 text-zinc-600 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-zinc-300">
                {rows.length === 0
                  ? 'Your Google Sheet has 0 video rows yet'
                  : 'No rows match your selected filters'}
              </p>
              <p className="text-xs text-zinc-500 max-w-md mx-auto">
                {rows.length === 0
                  ? 'Add your first video row manually here, or copy the Nightly Gemini Task Prompt so Gemini automatically populates tomorrow’s rows.'
                  : 'Clear the format or status filter to see all rows from your Google Sheet.'}
              </p>
              {rows.length === 0 && (
                <button
                  type="button"
                  onClick={openAddModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Add First Video Row</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-zinc-800/80 bg-[#0d0d11] text-[11px] uppercase tracking-wider text-zinc-400">
                    <th className="py-3 px-4 font-medium">Thumb</th>
                    <th className="py-3 px-4 font-medium">Video Details</th>
                    <th className="py-3 px-4 font-medium">Schedule (IST)</th>
                    <th className="py-3 px-4 font-medium">Assets</th>
                    <th className="py-3 px-4 font-medium">Status & YouTube</th>
                    <th className="py-3 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60 text-sm">
                  {filteredRows.map((row) => {
                    const thumbPreview = toDirectPreviewImageUrl(row.thumbnailUrl);
                    const projectNum = projectMap.get(row.rowIndex) ?? 1;
                    return (
                      <tr key={row.rowIndex} className="hover:bg-zinc-900/40 transition-colors">
                        <td className="py-3 px-4 align-top">
                          <div className="w-20 h-12 rounded-md bg-[#09090b] border border-zinc-800 overflow-hidden flex items-center justify-center shrink-0">
                            {thumbPreview ? (
                              <img
                                src={thumbPreview}
                                alt={`Thumbnail for ${row.title}`}
                                className="w-full h-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <ImageIcon className="w-4 h-4 text-zinc-600" aria-hidden="true" />
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 align-top max-w-md">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-zinc-500">
                              #{row.rowIndex} · {row.rowId}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300">
                              {row.format === 'Full' ? '16:9 Full' : '9:16 Short'}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] font-mono text-zinc-400">
                              P{projectNum}
                            </span>
                          </div>
                          <div className="font-medium text-zinc-100 mt-1 line-clamp-1">
                            {row.title || '(Untitled)'}
                          </div>
                          {row.tags && (
                            <div className="text-xs text-zinc-500 mt-0.5 truncate">
                              {row.tags}
                            </div>
                          )}
                          {row.notes && (
                            <div className="text-xs text-rose-300/90 mt-1 line-clamp-1">
                              {row.notes}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 align-top font-mono text-xs text-zinc-300 whitespace-nowrap">
                          <div>{row.dateIst}</div>
                          <div className="text-zinc-400 mt-0.5">{row.scheduledTimeIst} IST</div>
                        </td>
                        <td className="py-3 px-4 align-top text-xs whitespace-nowrap space-y-1">
                          <div>
                            {row.videoUrl ? (
                              <a
                                href={row.videoUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                              >
                                <span>Video Link</span>
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="text-amber-400">Missing Video URL</span>
                            )}
                          </div>
                          <div>
                            {row.thumbnailUrl ? (
                              <a
                                href={row.thumbnailUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200"
                              >
                                <span>Thumbnail</span>
                                <ExternalLink className="w-3 h-3" aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="text-zinc-500">Auto Thumb</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 align-top whitespace-nowrap space-y-1.5">
                          <div>
                            <span
                              className={`inline-block px-2 py-0.5 rounded-md border text-xs font-medium ${STATUS_BADGE[row.status]}`}
                            >
                              {row.status}
                            </span>
                          </div>
                          {row.youtubeVideoId && (
                            <a
                              href={`https://youtu.be/${encodeURIComponent(row.youtubeVideoId)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-mono text-violet-300 hover:underline"
                            >
                              <span>{row.youtubeVideoId}</span>
                              <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            </a>
                          )}
                        </td>
                        <td className="py-3 px-4 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {(row.status === 'Ready' ||
                              row.status === 'Failed' ||
                              row.status === 'Paused') && (
                              <button
                                type="button"
                                disabled={isDispatching || !row.videoUrl.trim()}
                                onClick={() => onUploadRow(row)}
                                aria-label={
                                  row.status === 'Failed'
                                    ? `Retry upload for row ${row.rowId}`
                                    : `Upload row ${row.rowId} now`
                                }
                                title={
                                  !row.videoUrl.trim()
                                    ? 'Add a Video URL / Drive Link before uploading'
                                    : row.status === 'Failed'
                                      ? 'Reset to Ready and retry YouTube upload now'
                                      : 'Upload and schedule this video now'
                                }
                                className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border text-xs font-semibold disabled:opacity-40 ${
                                  row.status === 'Failed'
                                    ? 'bg-amber-600/20 hover:bg-amber-600/35 border-amber-500/40 text-amber-200'
                                    : 'bg-emerald-600/20 hover:bg-emerald-600/35 border-emerald-500/40 text-emerald-200'
                                }`}
                              >
                                {row.status === 'Failed' ? (
                                  <>
                                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Retry</span>
                                  </>
                                ) : (
                                  <>
                                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Upload</span>
                                  </>
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setPreviewRow(row)}
                              aria-label={`Preview video for row ${row.rowId}`}
                              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-violet-600/15 hover:bg-violet-600/30 border border-violet-500/35 text-violet-200 text-xs font-medium"
                            >
                              <Play className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Preview</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(row)}
                              aria-label={`Edit row ${row.rowId}`}
                              className="p-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 hover:text-white"
                            >
                              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onRequestDeleteRow(row)}
                              aria-label={`Delete row ${row.rowId}`}
                              className="p-2 rounded-lg bg-zinc-900 hover:bg-rose-950/60 border border-zinc-800 hover:border-rose-500/40 text-zinc-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Add / Edit Video Row Modal */}
      {editorMode !== 'closed' && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="row-editor-title"
        >
          <form
            onSubmit={handleEditorSubmit}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl bg-[#121216] border border-zinc-800 shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-zinc-800/80 flex items-center justify-between">
              <h3 id="row-editor-title" className="text-sm font-semibold text-zinc-100">
                {editorMode === 'add'
                  ? 'Add Video Row to Google Sheet'
                  : `Edit Row #${editingRowIndex} (${formDraft.rowId})`}
              </h3>
              <button
                type="button"
                onClick={() => setEditorMode('closed')}
                aria-label="Close editor"
                className="p-1 rounded text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Row ID</label>
                  <input
                    type="text"
                    value={formDraft.rowId}
                    onChange={(e) => setFormDraft({ ...formDraft, rowId: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Date (IST)</label>
                  <input
                    type="date"
                    value={formDraft.dateIst}
                    onChange={(e) => setFormDraft({ ...formDraft, dateIst: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Time (IST)</label>
                  <input
                    type="time"
                    value={formDraft.scheduledTimeIst}
                    onChange={(e) =>
                      setFormDraft({ ...formDraft, scheduledTimeIst: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Format</label>
                  <select
                    value={formDraft.format}
                    onChange={(e) =>
                      setFormDraft({ ...formDraft, format: e.target.value as SheetVideoFormat })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                  >
                    <option value="Short">Short (9:16)</option>
                    <option value="Full">Full (16:9)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  YouTube Title (max 100 chars)
                </label>
                <input
                  type="text"
                  maxLength={100}
                  required
                  value={formDraft.title}
                  onChange={(e) => setFormDraft({ ...formDraft, title: e.target.value })}
                  placeholder="Enter video title..."
                  className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  Description (SEO + Chapters)
                </label>
                <textarea
                  rows={3}
                  value={formDraft.description}
                  onChange={(e) => setFormDraft({ ...formDraft, description: e.target.value })}
                  placeholder="Video description, hashtags, and timestamps..."
                  className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    Video URL or Google Drive Link
                  </label>
                  <input
                    type="url"
                    value={formDraft.videoUrl}
                    onChange={(e) => setFormDraft({ ...formDraft, videoUrl: e.target.value })}
                    placeholder="https://drive.google.com/file/d/.../view"
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    Thumbnail URL or Google Drive Link
                  </label>
                  <input
                    type="url"
                    value={formDraft.thumbnailUrl}
                    onChange={(e) => setFormDraft({ ...formDraft, thumbnailUrl: e.target.value })}
                    placeholder="https://drive.google.com/file/d/.../view"
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-zinc-400 mb-1">Tags (comma-separated)</label>
                  <input
                    type="text"
                    value={formDraft.tags}
                    onChange={(e) => setFormDraft({ ...formDraft, tags: e.target.value })}
                    placeholder="hindi story, mystery, shorts"
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Status</label>
                  <select
                    value={formDraft.status}
                    onChange={(e) =>
                      setFormDraft({ ...formDraft, status: e.target.value as SheetRowStatus })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                  >
                    <option value="Ready">Ready</option>
                    <option value="Paused">Paused</option>
                    <option value="Scheduled">Scheduled</option>
                    <option value="Published">Published</option>
                    <option value="Failed">Failed</option>
                  </select>
                </div>
              </div>

              {formError && (
                <p role="alert" className="text-xs text-rose-400">
                  {formError}
                </p>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-zinc-800/80 bg-[#0d0d11] flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setEditorMode('closed')}
                className="px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
              >
                {editorMode === 'add' ? 'Review & Add to Sheet' : 'Review & Save to Sheet'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* In-App Video, Thumbnail & Upload Readiness Preview Modal */}
      <VideoPreviewModal
        row={previewRow}
        projectNum={previewRow ? projectMap.get(previewRow.rowIndex) ?? 1 : 1}
        isDispatching={isDispatching}
        onUploadRow={onUploadRow}
        onClose={() => setPreviewRow(null)}
      />
    </div>
  );
}
