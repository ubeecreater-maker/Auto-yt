import { useState, type FormEvent } from 'react';
import { Check, Copy, Save, Sparkles, Table2 } from 'lucide-react';
import type { ConnectedSheetInfo, SettingsConfig } from '../types/automation';
import { buildGeminiTaskPrompt, SHEET_HEADERS } from '../lib/sheetSchema';

interface GeminiTaskGuideViewProps {
  settings: SettingsConfig;
  sheetInfo: ConnectedSheetInfo | null;
  onSaveSettings: (updates: Partial<SettingsConfig>) => Promise<void>;
}

export default function GeminiTaskGuideView({
  settings,
  sheetInfo,
  onSaveSettings,
}: GeminiTaskGuideViewProps) {
  const [niche, setNiche] = useState(settings.channel_niche);
  const [language, setLanguage] = useState(settings.channel_language);
  const [dailyShorts, setDailyShorts] = useState(settings.daily_shorts_target);
  const [dailyFull, setDailyFull] = useState(settings.daily_full_target);
  const [isSaving, setIsSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generatedPrompt = buildGeminiTaskPrompt({
    sheetTitle: sheetInfo?.spreadsheetTitle || settings.spreadsheet_title,
    sheetUrl:
      sheetInfo?.spreadsheetUrl ||
      (settings.spreadsheet_id
        ? `https://docs.google.com/spreadsheets/d/${settings.spreadsheet_id}/edit`
        : ''),
    tabName: sheetInfo?.selectedTab || settings.sheet_tab || 'VideoQueue',
    defaultSlots: settings.publish_slots_ist,
    channelNiche: niche,
    language,
    dailyShorts,
    dailyFull,
  });

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setIsSaving(true);
    setSavedMsg(null);
    try {
      await onSaveSettings({
        channel_niche: niche,
        channel_language: language,
        daily_shorts_target: dailyShorts,
        daily_full_target: dailyFull,
      });
      setSavedMsg('Saved Gemini Task preferences.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleCopyPrompt() {
    await navigator.clipboard.writeText(generatedPrompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2200);
  }

  return (
    <div className="space-y-6">
      {/* Customize Your Nightly Gemini Scheduled Task */}
      <form
        onSubmit={handleSave}
        className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-violet-400" aria-hidden="true" />
          <h2 className="text-base font-semibold text-zinc-100">
            Nightly Gemini Scheduled Task Setup
          </h2>
        </div>
        <p className="text-xs text-zinc-400 leading-relaxed">
          Use your Gemini Subscription&apos;s Scheduled Actions / Tasks feature to generate videos every night and automatically fill your connected Google Sheet. Configure your channel details below to generate the exact copy-paste task prompt.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-1">
          <div>
            <label htmlFor="gt-niche" className="block text-xs text-zinc-400 mb-1.5">
              Channel Niche / Topic Style
            </label>
            <input
              id="gt-niche"
              type="text"
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              placeholder="e.g. Hindi Mystery & Facts"
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>

          <div>
            <label htmlFor="gt-lang" className="block text-xs text-zinc-400 mb-1.5">
              Video Language
            </label>
            <input
              id="gt-lang"
              type="text"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="Hindi / Hinglish"
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>

          <div>
            <label htmlFor="gt-shorts" className="block text-xs text-zinc-400 mb-1.5">
              Daily Shorts Target (9:16)
            </label>
            <input
              id="gt-shorts"
              type="number"
              min={0}
              max={20}
              value={dailyShorts}
              onChange={(e) => setDailyShorts(Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm font-mono text-zinc-100 tabular-nums focus:outline-none focus:border-violet-500"
            />
          </div>

          <div>
            <label htmlFor="gt-full" className="block text-xs text-zinc-400 mb-1.5">
              Daily Full Videos (16:9)
            </label>
            <input
              id="gt-full"
              type="number"
              min={0}
              max={5}
              value={dailyFull}
              onChange={(e) => setDailyFull(Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm font-mono text-zinc-100 tabular-nums focus:outline-none focus:border-violet-500"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80">
          <span className="text-xs text-emerald-400">{savedMsg || ''}</span>
          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-100 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isSaving ? 'Saving...' : 'Save Task Preferences'}</span>
          </button>
        </div>
      </form>

      {/* Ready-to-Copy Prompt for Gemini Tasks */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              Copy-Paste Prompt for Your Gemini Scheduled Task
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Paste this directly into Gemini → Scheduled Actions so every night&apos;s output matches your uploader columns exactly.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copied Prompt</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Gemini Task Prompt</span>
              </>
            )}
          </button>
        </div>

        <pre className="p-4 rounded-lg bg-[#09090b] border border-zinc-800 text-xs text-zinc-200 font-mono whitespace-pre-wrap leading-relaxed overflow-x-auto">
          {generatedPrompt}
        </pre>
      </section>

      {/* Exact 12-Column Google Sheet Contract */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-3.5">
        <div className="flex items-center gap-2">
          <Table2 className="w-4 h-4 text-emerald-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-zinc-100">
            12-Column Google Sheet Contract (A → L)
          </h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {SHEET_HEADERS.map((colName, idx) => {
            const letter = String.fromCharCode(65 + idx);
            return (
              <div
                key={colName}
                className="px-3 py-2.5 rounded-lg bg-[#09090b] border border-zinc-800/80 flex items-center gap-2.5"
              >
                <span className="w-6 h-6 rounded bg-zinc-900 border border-zinc-800 text-violet-400 font-mono font-semibold flex items-center justify-center shrink-0">
                  {letter}
                </span>
                <span className="text-zinc-200 font-medium truncate">{colName}</span>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-zinc-400">
          Tip: Both direct HTTPS links and Google Drive share links (<span className="font-mono text-zinc-300">drive.google.com/file/d/.../view</span>) are automatically supported by <span className="font-mono text-zinc-300">worker/sheet_uploader.py</span>. Just make sure Drive files are shared as &ldquo;Anyone with the link can view&rdquo;.
        </p>
      </section>
    </div>
  );
}
