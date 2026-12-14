import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Film,
  Image as ImageIcon,
  RotateCcw,
  Upload,
  X,
  Youtube,
} from 'lucide-react';
import type { SheetVideoRow } from '../types/automation';
import {
  auditSheetRowReadiness,
  resolveVideoPreviewTarget,
  toDirectPreviewImageUrl,
} from '../lib/sheetSchema';

interface VideoPreviewModalProps {
  row: SheetVideoRow | null;
  projectNum: 1 | 2;
  isDispatching?: boolean;
  onUploadRow?: (row: SheetVideoRow) => void;
  onClose: () => void;
}

export default function VideoPreviewModal({
  row,
  projectNum,
  isDispatching = false,
  onUploadRow,
  onClose,
}: VideoPreviewModalProps) {
  if (!row) return null;

  const preview = resolveVideoPreviewTarget(row.videoUrl);
  const thumbUrl = toDirectPreviewImageUrl(row.thumbnailUrl);
  const audit = auditSheetRowReadiness(row);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-preview-title"
    >
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-xl bg-[#121216] border border-zinc-800 shadow-2xl">
        <div className="px-5 py-4 border-b border-zinc-800/80 flex items-center justify-between gap-3 sticky top-0 bg-[#121216] z-10">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-mono text-zinc-400">
              <span>Row #{row.rowIndex}</span>
              <span>·</span>
              <span>{row.rowId}</span>
              <span>·</span>
              <span>{row.format === 'Full' ? '16:9 Full' : '9:16 Short'}</span>
              <span>·</span>
              <span>YouTube P{projectNum}</span>
            </div>
            <h3 id="video-preview-title" className="text-sm font-semibold text-zinc-100 truncate mt-0.5">
              {row.title || '(Untitled Row)'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close video preview"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Live Video Player or Missing Video Warning */}
          <div className="rounded-xl bg-[#09090b] border border-zinc-800 overflow-hidden">
            {preview.kind === 'direct-video' && preview.src ? (
              <video
                src={preview.src}
                poster={thumbUrl || undefined}
                controls
                playsInline
                className="w-full max-h-[380px] bg-black"
              />
            ) : preview.kind === 'drive-embed' && preview.src ? (
              <iframe
                src={preview.src}
                title={`Google Drive preview for ${row.title}`}
                allow="autoplay; fullscreen"
                className="w-full h-[360px] bg-black border-0"
              />
            ) : (
              <div className="py-12 px-6 text-center space-y-2">
                <Film className="w-8 h-8 text-amber-400 mx-auto" aria-hidden="true" />
                <p className="text-sm font-medium text-zinc-200">
                  No real video file linked in this row yet
                </p>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  Column G (<span className="font-mono text-zinc-300">Video URL / Drive Link</span>) must contain a shareable Google Drive video link or direct <span className="font-mono text-zinc-300">.mp4</span> URL so the morning GitHub Actions worker can upload it to YouTube.
                </p>
              </div>
            )}
          </div>

          {/* Upload Readiness Audit */}
          <div
            className={`p-4 rounded-xl border text-xs space-y-2 ${
              audit.isUploadReady
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-100'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-100'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {audit.isUploadReady ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
                  <span>Ready for Automatic YouTube Upload</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                  <span>Action Needed Before Auto-Upload</span>
                </>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
              <div className={audit.hasValidTitle ? 'text-emerald-300' : 'text-rose-300'}>
                {audit.hasValidTitle ? '✓' : '✗'} Title (3–100 chars)
              </div>
              <div className={audit.hasValidVideoUrl ? 'text-emerald-300' : 'text-rose-300'}>
                {audit.hasValidVideoUrl ? '✓' : '✗'} Video URL
              </div>
              <div className={audit.hasThumbnailUrl ? 'text-emerald-300' : 'text-zinc-400'}>
                {audit.hasThumbnailUrl ? '✓ Custom Thumb' : '• Auto Thumb'}
              </div>
              <div className={audit.hasValidSchedule ? 'text-emerald-300' : 'text-rose-300'}>
                {audit.hasValidSchedule ? '✓' : '✗'} {row.dateIst} {row.scheduledTimeIst} IST
              </div>
            </div>
            {audit.issues.length > 0 && (
              <ul className="list-disc list-inside text-amber-200/90 space-y-0.5 pt-1">
                {audit.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </div>

          {/* Thumbnail + Metadata Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-400">Thumbnail Preview</div>
              <div className="aspect-video rounded-lg bg-[#09090b] border border-zinc-800 overflow-hidden flex items-center justify-center">
                {thumbUrl ? (
                  <img
                    src={thumbUrl}
                    alt={`Thumbnail for ${row.title}`}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="text-center p-3 space-y-1">
                    <ImageIcon className="w-5 h-5 text-zinc-600 mx-auto" aria-hidden="true" />
                    <div className="text-[11px] text-zinc-500">Auto-generated by YouTube</div>
                  </div>
                )}
              </div>
            </div>

            <div className="sm:col-span-2 space-y-3 text-xs">
              <div>
                <div className="text-zinc-500 mb-1">Description</div>
                <div className="p-2.5 rounded-lg bg-[#09090b] border border-zinc-800 text-zinc-200 whitespace-pre-wrap max-h-28 overflow-y-auto">
                  {row.description || '(No description in sheet)'}
                </div>
              </div>
              <div>
                <div className="text-zinc-500 mb-1">Tags</div>
                <div className="text-zinc-300 font-mono">{row.tags || '(No tags)'}</div>
              </div>
              {row.notes && (
                <div>
                  <div className="text-zinc-500 mb-1">Uploader Notes / Error</div>
                  <div className="text-rose-300 font-mono">{row.notes}</div>
                </div>
              )}
            </div>
          </div>

          {/* Quick External Links */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-800/80 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {row.videoUrl && (
                <a
                  href={row.videoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200"
                >
                  <span>Open Video Source</span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
              {row.youtubeVideoId && (
                <a
                  href={`https://youtu.be/${encodeURIComponent(row.youtubeVideoId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200"
                >
                  <Youtube className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Watch on YouTube ({row.youtubeVideoId})</span>
                </a>
              )}
            </div>
            <div className="flex items-center gap-2">
              {onUploadRow &&
                (row.status === 'Ready' || row.status === 'Failed' || row.status === 'Paused') && (
                  <button
                    type="button"
                    disabled={isDispatching || !audit.hasValidVideoUrl}
                    onClick={() => {
                      onUploadRow(row);
                      onClose();
                    }}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50 ${
                      row.status === 'Failed'
                        ? 'bg-amber-600 hover:bg-amber-500 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                    }`}
                  >
                    {row.status === 'Failed' ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry Upload</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Upload Now</span>
                      </>
                    )}
                  </button>
                )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
