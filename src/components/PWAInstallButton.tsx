import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export default function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  async function handleClick() {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="Install KathaFlow Studio App"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100 font-medium transition-colors whitespace-nowrap ${
          compact ? 'px-2.5 py-2 text-xs' : 'w-full px-3 py-2 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
        <span>Install App</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#121216] border border-zinc-800 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-violet-400" aria-hidden="true" />
                </div>
                <div>
                  <h3 id="pwa-install-guide-title" className="text-sm font-semibold text-zinc-100">
                    Install KathaFlow Studio
                  </h3>
                  <p className="text-xs text-zinc-400">Add to your Home Screen like a native app</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close install instructions"
                onClick={() => setShowGuide(false)}
                className="p-1 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {isIOS ? (
              <ol className="text-xs text-zinc-300 space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Tap the <strong className="text-zinc-100">Share</strong> icon in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-zinc-100">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-zinc-100">Add</strong> — KathaFlow opens full-screen like an app.
                </li>
              </ol>
            ) : (
              <ol className="text-xs text-zinc-300 space-y-2 list-decimal list-inside leading-relaxed">
                <li>
                  Open this site in <strong className="text-zinc-100">Google Chrome</strong> (`autoyt-theta.vercel.app`).
                </li>
                <li>
                  Tap the <strong className="text-zinc-100">⋮ (3 dots)</strong> menu at the top right.
                </li>
                <li>
                  Tap <strong className="text-zinc-100">Install app</strong> or <strong className="text-zinc-100">Add to Home screen</strong>.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
