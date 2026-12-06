import {
  AudioLines, Check, FileAudio, LoaderCircle, RefreshCw, SlidersHorizontal, Speaker,
} from "lucide-react";
import { useDialogFocus } from "../hooks/useDialogFocus";
import {
  effectiveStreamQuality,
  qualityTiers,
  tierDetail,
  tierLabel,
  type DesktopSettings,
  type QualityTier,
} from "../lib/settings";
import { resolveSignalPath } from "../lib/signalPath";
import type { SongSummary } from "../types";

export function SignalPathSheet({
  equalizerActive,
  crossfadeSeconds,
  isDownloaded,
  isReloading,
  onClose,
  onReloadSource,
  onSelectTier,
  settings,
  track,
}: {
  equalizerActive?: boolean;
  crossfadeSeconds?: number;
  isDownloaded?: boolean;
  isReloading?: boolean;
  onClose: () => void;
  onReloadSource?: () => void;
  onSelectTier: (tier: QualityTier) => void;
  settings: DesktopSettings;
  track?: SongSummary;
}) {
  const dialogRef = useDialogFocus<HTMLDivElement>(onClose);
  const activeTier = effectiveStreamQuality(settings);

  const path = track
    ? resolveSignalPath({
        song: track,
        settings,
        isDownloaded,
        equalizerActive,
        crossfadeSeconds,
      })
    : undefined;

  const handleSelectTier = (tier: QualityTier) => {
    onSelectTier(tier);
    onReloadSource?.();
  };

  return (
    <div className="modal-scrim">
      <div
        aria-labelledby="signal-path-title"
        aria-modal="true"
        className="desktop-modal signal-path-modal"
        ref={dialogRef}
        role="dialog"
      >
        <div className="signal-path-modal__header">
          <h2 id="signal-path-title">
            {track ? "Audio Signal Path" : "Streaming Quality"}
          </h2>
        </div>

        <div className="signal-path-modal__content">
          {path && (
            <section aria-label="Signal path details" className="signal-path-section">
              <div className="signal-path-section__summary">
                <strong>{path.headline}</strong>
                <p>{path.summary}</p>
              </div>

              <div className="signal-path-stages">
                <div className="signal-path-stage">
                  <span className="signal-path-stage__icon" aria-hidden="true">
                    <FileAudio size={16} />
                  </span>
                  <div className="signal-path-stage__copy">
                    <strong>Source</strong>
                    <span>{path.source}</span>
                  </div>
                </div>

                <div className="signal-path-stage">
                  <span className="signal-path-stage__icon" aria-hidden="true">
                    <RefreshCw size={16} />
                  </span>
                  <div className="signal-path-stage__copy">
                    <strong>Server transcode</strong>
                    <span>{path.transcode}</span>
                  </div>
                </div>

                <div className="signal-path-stage">
                  <span className="signal-path-stage__icon" aria-hidden="true">
                    <SlidersHorizontal size={16} />
                  </span>
                  <div className="signal-path-stage__copy">
                    <strong>Splynt processing</strong>
                    <span>{path.processing}</span>
                  </div>
                </div>

                <div className="signal-path-stage">
                  <span className="signal-path-stage__icon" aria-hidden="true">
                    <AudioLines size={16} />
                  </span>
                  <div className="signal-path-stage__copy">
                    <strong>Decode</strong>
                    <span>{path.decode}</span>
                  </div>
                </div>

                <div className="signal-path-stage">
                  <span className="signal-path-stage__icon" aria-hidden="true">
                    <Speaker size={16} />
                  </span>
                  <div className="signal-path-stage__copy">
                    <strong>Output</strong>
                    <span>{path.output}</span>
                  </div>
                </div>
              </div>

              <p className="signal-path-disclaimer">{path.note}</p>
              <hr className="signal-path-divider" />
            </section>
          )}

          <section aria-label="Streaming quality picker" className="quality-tiers-section">
            <h3 className="quality-tiers-title">Streaming Quality</h3>
            <p className="quality-tiers-subtitle">
              The current source keeps playing. Splynt switches the prepared source at the live song time.
            </p>

            {isReloading && (
              <div aria-live="polite" className="quality-reloading-status" role="status">
                <LoaderCircle className="loading-spinner" size={14} />
                <span>Preparing without stopping playback…</span>
              </div>
            )}

            <div className="quality-tiers-list" role="radiogroup">
              {qualityTiers.map((tier) => {
                const selected = activeTier === tier;
                return (
                  <button
                    aria-checked={selected}
                    className={`quality-tier-option ${selected ? "quality-tier-option--selected" : ""}`}
                    disabled={isReloading}
                    key={tier}
                    onClick={() => handleSelectTier(tier)}
                    role="radio"
                    type="button"
                  >
                    <div className="quality-tier-option__info">
                      <strong>{tierLabel(tier)}</strong>
                      <small>{tierDetail(tier)}</small>
                    </div>
                    {selected && (
                      <span className="quality-tier-option__check" aria-hidden="true">
                        <Check size={16} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <div className="signal-path-modal__actions">
          <button className="modal-primary" onClick={onClose} type="button">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
