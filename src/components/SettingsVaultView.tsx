import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileCode2,
  GitBranch,
  Instagram,
  KeyRound,
  RotateCcw,
  Save,
  Youtube,
} from 'lucide-react';
import type { EnvStatusSummary, SettingsConfig } from '../types/automation';
import { formatApiFailureMessage, parseJsonSafe } from '../lib/safeFetch';

interface SettingsVaultViewProps {
  settings: SettingsConfig;
  envStatus: EnvStatusSummary;
  rowCount: number;
  sheetTab: string;
  onSaveSettings: (updates: Partial<SettingsConfig>) => Promise<void>;
  onRequestResetQueue: () => void;
}

export default function SettingsVaultView({
  settings,
  envStatus,
  rowCount,
  sheetTab,
  onSaveSettings,
  onRequestResetQueue,
}: SettingsVaultViewProps) {
  const [draft, setDraft] = useState<SettingsConfig>(settings);
  const [isSaving, setIsSaving] = useState(false);
  const [saveBanner, setSaveBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [githubTest, setGithubTest] = useState<{ loading: boolean; ok?: boolean; msg?: string }>({
    loading: false,
  });
  const [youtubeTest, setYoutubeTest] = useState<{ loading: boolean; ok?: boolean; msg?: string }>({
    loading: false,
  });
  const [instagramTest, setInstagramTest] = useState<{ loading: boolean; ok?: boolean; msg?: string }>({
    loading: false,
  });

  // Dual YouTube OAuth2 Token Helper
  const [oauthProject, setOauthProject] = useState<1 | 2>(1);
  const [oauthRedirectUri, setOauthRedirectUri] = useState(
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/oauth/callback`
      : 'http://localhost:3000/api/oauth/callback'
  );
  const [generatedAuthUrl, setGeneratedAuthUrl] = useState<string | null>(null);
  const [authCode, setAuthCode] = useState('');
  const [oauthResult, setOauthResult] = useState<{
    loading: boolean;
    error?: string;
    refreshToken?: string | null;
    envKey?: string;
  }>({ loading: false });
  const [copiedToken, setCopiedToken] = useState(false);

  async function handleSaveForm(e: FormEvent) {
    e.preventDefault();
    setIsSaving(true);
    setSaveBanner(null);
    try {
      await onSaveSettings(draft);
      setSaveBanner({ type: 'ok', text: 'Configuration and IST slots saved.' });
    } catch (err) {
      setSaveBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setIsSaving(false);
    }
  }

  async function handleTestGithub() {
    setGithubTest({ loading: true });
    try {
      const res = await fetch('/api/health/github', { method: 'POST' });
      const parsed = await parseJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!parsed.data) {
        setGithubTest({
          loading: false,
          ok: false,
          msg: formatApiFailureMessage(parsed.status, parsed.rawText, 'GitHub health check failed.'),
        });
        return;
      }
      setGithubTest({
        loading: false,
        ok: parsed.ok && Boolean(parsed.data.ok),
        msg: parsed.data.message || parsed.data.error || 'GitHub health check completed.',
      });
    } catch (err) {
      setGithubTest({
        loading: false,
        ok: false,
        msg: err instanceof Error ? err.message : 'GitHub health check failed.',
      });
    }
  }

  async function handleTestYoutube() {
    setYoutubeTest({ loading: true });
    try {
      const res = await fetch('/api/youtube/test', { method: 'POST' });
      const parsed = await parseJsonSafe<{
        ok?: boolean;
        project1?: { connected: boolean; channelTitle?: string; error?: string };
        project2?: { connected: boolean; channelTitle?: string; error?: string };
        error?: string;
      }>(res);
      if (!parsed.data) {
        setYoutubeTest({
          loading: false,
          ok: false,
          msg: formatApiFailureMessage(parsed.status, parsed.rawText, 'YouTube Data API v3 check failed.'),
        });
        return;
      }
      const data = parsed.data;
      if (data.error) {
        setYoutubeTest({ loading: false, ok: false, msg: data.error });
        return;
      }
      const p1 = data.project1?.connected
        ? `Project 1: ${data.project1.channelTitle}`
        : `Project 1: ${data.project1?.error || 'Not configured'}`;
      const p2 = data.project2?.connected
        ? `Project 2: ${data.project2.channelTitle}`
        : `Project 2: ${data.project2?.error || 'Not configured'}`;
      setYoutubeTest({ loading: false, ok: Boolean(data.ok), msg: `${p1}  |  ${p2}` });
    } catch (err) {
      setYoutubeTest({
        loading: false,
        ok: false,
        msg: err instanceof Error ? err.message : 'YouTube Data API v3 check failed.',
      });
    }
  }

  async function handleTestInstagram() {
    setInstagramTest({ loading: true });
    try {
      const res = await fetch('/api/instagram/test', { method: 'POST' });
      const parsed = await parseJsonSafe<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!parsed.data) {
        setInstagramTest({
          loading: false,
          ok: false,
          msg: formatApiFailureMessage(parsed.status, parsed.rawText, 'Instagram Graph API check failed.'),
        });
        return;
      }
      setInstagramTest({
        loading: false,
        ok: parsed.ok && Boolean(parsed.data.ok),
        msg: parsed.data.message || parsed.data.error || 'Instagram check completed.',
      });
    } catch (err) {
      setInstagramTest({
        loading: false,
        ok: false,
        msg: err instanceof Error ? err.message : 'Instagram Graph API check failed.',
      });
    }
  }

  async function handleBuildOAuthUrl() {
    setOauthResult({ loading: true });
    setGeneratedAuthUrl(null);
    const clientId = oauthProject === 1 ? draft.youtube_client_1_id : draft.youtube_client_2_id;
    try {
      const params = new URLSearchParams({
        project: String(oauthProject),
        redirectUri: oauthRedirectUri,
      });
      if (clientId) params.set('clientId', clientId);
      const res = await fetch(`/api/oauth?${params.toString()}`);
      const parsed = await parseJsonSafe<{ authUrl?: string; error?: string }>(res);
      if (!parsed.data) {
        setOauthResult({
          loading: false,
          error: formatApiFailureMessage(parsed.status, parsed.rawText, 'Could not generate OAuth URL.'),
        });
        return;
      }
      if (!parsed.ok || !parsed.data.authUrl) {
        setOauthResult({ loading: false, error: parsed.data.error || 'Could not generate OAuth URL.' });
        return;
      }
      setGeneratedAuthUrl(parsed.data.authUrl);
      setOauthResult({ loading: false });
    } catch (err) {
      setOauthResult({
        loading: false,
        error: err instanceof Error ? err.message : 'OAuth URL error.',
      });
    }
  }

  async function handleExchangeOAuthCode(e: FormEvent) {
    e.preventDefault();
    if (!authCode.trim()) {
      setOauthResult({ loading: false, error: 'Paste the authorization code first.' });
      return;
    }
    setOauthResult({ loading: true });
    try {
      const res = await fetch('/api/oauth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: oauthProject,
          code: authCode.trim(),
          redirectUri: oauthRedirectUri,
        }),
      });
      const parsed = await parseJsonSafe<{
        ok?: boolean;
        refresh_token?: string | null;
        envKey?: string;
        error?: string;
      }>(res);
      if (!parsed.data) {
        setOauthResult({
          loading: false,
          error: formatApiFailureMessage(parsed.status, parsed.rawText, 'Token exchange failed.'),
        });
        return;
      }
      if (!parsed.ok || !parsed.data.ok) {
        setOauthResult({ loading: false, error: parsed.data.error || 'Token exchange failed.' });
        return;
      }
      setOauthResult({
        loading: false,
        refreshToken: parsed.data.refresh_token,
        envKey: parsed.data.envKey,
      });
    } catch (err) {
      setOauthResult({
        loading: false,
        error: err instanceof Error ? err.message : 'Token exchange request failed.',
      });
    }
  }

  function updatePublishSlot(index: number, value: string) {
    const next = [...draft.publish_slots_ist];
    next[index] = value;
    setDraft({ ...draft, publish_slots_ist: next });
  }

  return (
    <div className="space-y-6">
      {/* Server Environment Secrets Vault */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">
              Server Environment Vault & Live API Checks
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Zero billing required — free YouTube Data API v3 (20,000 daily units across 2 projects), free Google Sheets API, and free GitHub Actions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={youtubeTest.loading}
              onClick={handleTestYoutube}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
            >
              <Youtube className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{youtubeTest.loading ? 'Testing YouTube...' : 'Test YouTube API'}</span>
            </button>
            <button
              type="button"
              disabled={instagramTest.loading}
              onClick={handleTestInstagram}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-medium disabled:opacity-50 whitespace-nowrap"
            >
              <Instagram className="w-3.5 h-3.5 text-pink-400" aria-hidden="true" />
              <span>{instagramTest.loading ? 'Testing Instagram...' : 'Test Instagram API'}</span>
            </button>
            <button
              type="button"
              disabled={githubTest.loading}
              onClick={handleTestGithub}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-medium disabled:opacity-50 whitespace-nowrap"
            >
              <GitBranch className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
              <span>{githubTest.loading ? 'Testing GitHub...' : 'Test GitHub Repo'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 pt-2 border-t border-zinc-800/80">
          {[
            { label: 'YouTube Project 1', env: 'YOUTUBE_CLIENT_1_*', ok: envStatus.youtube_project_1_configured },
            { label: 'YouTube Project 2', env: 'YOUTUBE_CLIENT_2_*', ok: envStatus.youtube_project_2_configured },
            { label: 'Instagram Reels', env: 'INSTAGRAM_ACCOUNT_ID / TOKEN', ok: envStatus.instagram_configured },
            { label: 'GitHub Dispatch PAT', env: 'GITHUB_PAT', ok: envStatus.github_pat_configured },
            { label: 'Worker Sheet Auth', env: 'GOOGLE_SERVICE_ACCOUNT_JSON', ok: envStatus.google_service_account_configured },
            { label: 'Default Sheet Env', env: 'GOOGLE_SHEET_ID', ok: envStatus.google_sheet_id_env_configured },
          ].map((item) => (
            <div
              key={item.label}
              className="p-3 rounded-lg bg-[#09090b] border border-zinc-800/80 space-y-1"
            >
              <div className="text-xs font-medium text-zinc-200">{item.label}</div>
              <div className="font-mono text-[11px] text-zinc-500 truncate">{item.env}</div>
              <div className="pt-1">
                {item.ok ? (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Configured
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs text-amber-400">
                    <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    Set in Server Env
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>

        {(githubTest.msg || youtubeTest.msg || instagramTest.msg) && (
          <div className="space-y-2 text-xs">
            {youtubeTest.msg && (
              <div
                className={`p-3 rounded-lg border ${
                  youtubeTest.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                {youtubeTest.msg}
              </div>
            )}
            {instagramTest.msg && (
              <div
                className={`p-3 rounded-lg border ${
                  instagramTest.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                {instagramTest.msg}
              </div>
            )}
            {githubTest.msg && (
              <div
                className={`p-3 rounded-lg border ${
                  githubTest.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                }`}
              >
                {githubTest.msg}
              </div>
            )}
          </div>
        )}
      </section>

      {/* GitHub Repo + Default IST Slots Form */}
      <form onSubmit={handleSaveForm} className="space-y-6">
        <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-zinc-100">
            GitHub Actions Uploader Repository
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label htmlFor="gh-owner" className="block text-xs text-zinc-400 mb-1.5">
                GitHub Owner / Username
              </label>
              <input
                id="gh-owner"
                type="text"
                value={draft.github_owner}
                onChange={(e) => setDraft({ ...draft, github_owner: e.target.value })}
                placeholder="your-github-username"
                className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>
            <div>
              <label htmlFor="gh-repo" className="block text-xs text-zinc-400 mb-1.5">
                Repository Name
              </label>
              <input
                id="gh-repo"
                type="text"
                value={draft.github_repo}
                onChange={(e) => setDraft({ ...draft, github_repo: e.target.value })}
                placeholder="youtube-sheet-autopilot"
                className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>
            <div>
              <label htmlFor="gh-branch" className="block text-xs text-zinc-400 mb-1.5">
                Branch
              </label>
              <input
                id="gh-branch"
                type="text"
                value={draft.github_branch}
                onChange={(e) => setDraft({ ...draft, github_branch: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>
          </div>
        </section>

        <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-violet-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-zinc-100">
                Default Daily IST Publish Slots (Used in Gemini Task Prompt)
              </h3>
            </div>
            <span className="text-xs text-zinc-500">ISO-8601 +05:30 IST</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            {draft.publish_slots_ist.map((slotTime, idx) => (
              <div key={idx} className="space-y-1">
                <label
                  htmlFor={`ist-slot-${idx}`}
                  className={`block text-xs ${idx === 10 ? 'text-violet-300 font-medium' : 'text-zinc-400'}`}
                >
                  {idx === 10 ? 'Full Video' : `Short #${idx + 1} (P${idx < 6 ? 1 : 2})`}
                </label>
                <input
                  id={`ist-slot-${idx}`}
                  type="time"
                  value={slotTime}
                  onChange={(e) => updatePublishSlot(idx, e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 tabular-nums focus:outline-none focus:border-violet-500"
                />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800/80">
            <div>
              {saveBanner && (
                <span
                  className={`text-xs font-medium ${
                    saveBanner.type === 'ok' ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {saveBanner.text}
                </span>
              )}
            </div>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isSaving ? 'Saving...' : 'Save Configuration'}</span>
            </button>
          </div>
        </section>
      </form>

      {/* Dual YouTube OAuth2 Token Helper */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-violet-400" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-zinc-100">
                Dual-Project YouTube OAuth2 Refresh Token Helper
              </h3>
            </div>
            <p className="text-xs text-zinc-400">
              Generate free YouTube OAuth refresh tokens for Project 1 (Uploads 1–6) and Project 2 (Uploads 7–11+) to unlock 20,000 daily upload units.
            </p>
          </div>

          <div className="inline-flex items-center p-1 rounded-lg bg-[#09090b] border border-zinc-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                setOauthProject(1);
                setGeneratedAuthUrl(null);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                oauthProject === 1 ? 'bg-violet-600 text-white' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Project 1 (1–6)
            </button>
            <button
              type="button"
              onClick={() => {
                setOauthProject(2);
                setGeneratedAuthUrl(null);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                oauthProject === 2 ? 'bg-violet-600 text-white' : 'text-zinc-400 hover:text-zinc-100'
              }`}
            >
              Project 2 (7–11+)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="oauth-client-id" className="block text-xs text-zinc-400 mb-1.5">
              Project {oauthProject} OAuth Client ID
            </label>
            <input
              id="oauth-client-id"
              type="text"
              value={oauthProject === 1 ? draft.youtube_client_1_id : draft.youtube_client_2_id}
              onChange={(e) =>
                setDraft(
                  oauthProject === 1
                    ? { ...draft, youtube_client_1_id: e.target.value }
                    : { ...draft, youtube_client_2_id: e.target.value }
                )
              }
              placeholder="1234567890-abcdef.apps.googleusercontent.com"
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>
          <div>
            <label htmlFor="oauth-redirect-uri" className="block text-xs text-zinc-400 mb-1.5">
              Authorized Redirect URI
            </label>
            <input
              id="oauth-redirect-uri"
              type="url"
              value={oauthRedirectUri}
              onChange={(e) => setOauthRedirectUri(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={oauthResult.loading}
            onClick={handleBuildOAuthUrl}
            className="px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-100"
          >
            1. Generate Google Consent URL
          </button>
          {generatedAuthUrl && (
            <a
              href={generatedAuthUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/35 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
            >
              <span>Open Google OAuth Consent</span>
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          )}
        </div>

        <form onSubmit={handleExchangeOAuthCode} className="flex flex-col sm:flex-row gap-3 pt-3 border-t border-zinc-800/80">
          <input
            type="text"
            aria-label="OAuth authorization code"
            value={authCode}
            onChange={(e) => setAuthCode(e.target.value)}
            placeholder="2. Paste ?code=... from callback URL to mint Refresh Token"
            className="flex-1 px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
          />
          <button
            type="submit"
            disabled={oauthResult.loading}
            className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
          >
            Exchange for Refresh Token
          </button>
        </form>

        {oauthResult.error && (
          <p role="alert" className="text-xs text-rose-400">
            {oauthResult.error}
          </p>
        )}

        {oauthResult.refreshToken && (
          <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-2">
            <div className="flex items-center justify-between text-xs text-emerald-300 font-medium">
              <span>Copy once into {oauthResult.envKey}</span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(oauthResult.refreshToken || '');
                  setCopiedToken(true);
                  window.setTimeout(() => setCopiedToken(false), 2000);
                }}
                className="inline-flex items-center gap-1 text-emerald-200 hover:text-white"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{copiedToken ? 'Copied' : 'Copy Token'}</span>
              </button>
            </div>
            <div className="font-mono text-xs text-zinc-200 break-all bg-[#09090b] p-2.5 rounded border border-zinc-800">
              {oauthResult.refreshToken}
            </div>
          </div>
        )}
      </section>

      {/* Fresh Start / Reset Studio Queue */}
      <section className="bg-[#121216] border border-rose-500/30 rounded-xl p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-rose-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-zinc-100">
              Fresh Start / Reset Studio Queue
            </h3>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed max-w-2xl">
            Clear all {rowCount} video row(s) in <span className="font-mono text-zinc-200">{sheetTab}</span> and wipe dashboard Activity Logs to restart cleanly from Day 1. Your Row 1 sheet headers and all YouTube, Instagram, GitHub, and Service Account secrets remain untouched.
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestResetQueue}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 text-rose-200 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Reset Queue &amp; Start Fresh</span>
        </button>
      </section>

      {/* Worker Files Summary */}
      <section className="bg-[#121216] border border-zinc-800/80 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <FileCode2 className="w-4 h-4 text-zinc-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-zinc-100">Included Automation Files</h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs font-mono text-zinc-300">
          {[
            'worker/sheet_uploader.py',
            '.github/workflows/daily_autopilot.yml',
            'requirements.txt',
            'vercel.json · netlify.toml · DEPLOYMENT.md',
          ].map((file) => (
            <div
              key={file}
              className="px-3 py-2 rounded-lg bg-[#09090b] border border-zinc-800/80 truncate"
            >
              {file}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
