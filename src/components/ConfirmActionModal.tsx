import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmDialogState {
  title: string;
  description: string;
  details?: string[];
  confirmLabel: string;
  tone?: 'violet' | 'danger';
  onConfirm: () => Promise<void>;
}

interface ConfirmActionModalProps {
  dialog: ConfirmDialogState | null;
  busy: boolean;
  onCancel: () => void;
  onProceed: () => void;
}

/**
 * Mandatory explicit confirmation modal before any Google Sheets write, edit, sync, or delete operation.
 */
export default function ConfirmActionModal({
  dialog,
  busy,
  onCancel,
  onProceed,
}: ConfirmActionModalProps) {
  if (!dialog) return null;

  const isDanger = dialog.tone === 'danger';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-lg rounded-xl bg-[#121216] border border-zinc-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800/80 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                isDanger
                  ? 'bg-rose-500/15 text-rose-400 border border-rose-500/30'
                  : 'bg-violet-500/15 text-violet-400 border border-violet-500/30'
              }`}
            >
              <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            </div>
            <h2 id="confirm-dialog-title" className="text-sm font-semibold text-zinc-100">
              {dialog.title}
            </h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <p className="text-sm text-zinc-300 leading-relaxed">{dialog.description}</p>

          {dialog.details && dialog.details.length > 0 && (
            <ul className="rounded-lg bg-[#09090b] border border-zinc-800/80 p-3 space-y-1.5 text-xs text-zinc-400">
              {dialog.details.map((line, i) => (
                <li key={i} className="break-words leading-relaxed">
                  {line}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-zinc-800/80 bg-[#0d0d11] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onProceed}
            className={`px-4 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-50 transition-colors ${
              isDanger
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-violet-600 hover:bg-violet-500'
            }`}
          >
            {busy ? 'Updating Google Sheet...' : dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
