import { formatTimestamp, MIN_TRIM_DURATION } from '../timeline/trimLogic';
import type { SyncResult, TrimSettings, VideoClipInfo } from '../types';

export type PickBeepTarget = 'none' | 'main' | 'overlay';

export interface WaveformTimelineCallbacks {
  onSeek: (tMain: number) => void;
  onCustomTrimChange: (start: number, end: number) => void;
  onManualPickBeep: (target: 'main' | 'overlay', approxClipTime: number) => void;
}

export class WaveformTimeline {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly callbacks: WaveformTimelineCallbacks;

  private mainClip: VideoClipInfo | null = null;
  private overlayClip: VideoClipInfo | null = null;
  private sync: SyncResult | null = null;
  private trim: TrimSettings = { mode: 'overlap-only', start: 0, end: 10, beepPreRoll: 2.0 };
  private currentTime = 0;
  private pickTarget: PickBeepTarget = 'none';

  private dragMode: 'none' | 'playhead' | 'trim-start' | 'trim-end' = 'none';

  constructor(canvas: HTMLCanvasElement, callbacks: WaveformTimelineCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.callbacks = callbacks;

    this.bindPointerEvents();
    const ro = new ResizeObserver(() => this.draw());
    ro.observe(this.canvas);

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => this.draw());
  }

  public setState(state: {
    mainClip?: VideoClipInfo | null;
    overlayClip?: VideoClipInfo | null;
    sync?: SyncResult | null;
    trim?: TrimSettings;
    currentTime?: number;
    pickTarget?: PickBeepTarget;
  }): void {
    if (state.mainClip !== undefined) this.mainClip = state.mainClip;
    if (state.overlayClip !== undefined) this.overlayClip = state.overlayClip;
    if (state.sync !== undefined) this.sync = state.sync;
    if (state.trim !== undefined) this.trim = state.trim;
    if (state.currentTime !== undefined) this.currentTime = state.currentTime;
    if (state.pickTarget !== undefined) this.pickTarget = state.pickTarget;
    this.draw();
  }

  private getTimelineSpan(): { viewStart: number; viewEnd: number } {
    const mainDur = this.mainClip?.duration ?? 10;
    return { viewStart: 0, viewEnd: Math.max(0.5, mainDur) };
  }

  private xToTime(xCss: number, widthCss: number): number {
    const padL = 78;
    const padR = 16;
    const plotW = Math.max(1, widthCss - padL - padR);
    const { viewStart, viewEnd } = this.getTimelineSpan();
    const frac = Math.max(0, Math.min(1, (xCss - padL) / plotW));
    return viewStart + frac * (viewEnd - viewStart);
  }

  private timeToX(t: number, widthCss: number): number {
    const padL = 78;
    const padR = 16;
    const plotW = Math.max(1, widthCss - padL - padR);
    const { viewStart, viewEnd } = this.getTimelineSpan();
    return padL + ((t - viewStart) / Math.max(0.001, viewEnd - viewStart)) * plotW;
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.mainClip) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const tMain = this.xToTime(x, rect.width);

      // Handle manual click-to-pick beep mode first
      if (this.pickTarget === 'main') {
        this.callbacks.onManualPickBeep('main', tMain);
        return;
      }
      if (this.pickTarget === 'overlay' && this.overlayClip) {
        const offset = this.sync?.syncOffset ?? 0;
        const approxOv = Math.max(0, Math.min(this.overlayClip.duration, tMain - offset));
        this.callbacks.onManualPickBeep('overlay', approxOv);
        return;
      }

      const startX = this.timeToX(this.trim.start, rect.width);
      const endX = this.timeToX(this.trim.end, rect.width);

      if (Math.abs(x - startX) <= 10) {
        this.dragMode = 'trim-start';
      } else if (Math.abs(x - endX) <= 10) {
        this.dragMode = 'trim-end';
      } else {
        this.dragMode = 'playhead';
        this.callbacks.onSeek(tMain);
      }

      this.canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;

      if (!this.canvas.hasPointerCapture(e.pointerId) || this.dragMode === 'none') {
        if (this.pickTarget !== 'none') {
          this.canvas.style.cursor = 'crosshair';
        } else {
          const startX = this.timeToX(this.trim.start, rect.width);
          const endX = this.timeToX(this.trim.end, rect.width);
          this.canvas.style.cursor =
            Math.abs(x - startX) <= 10 || Math.abs(x - endX) <= 10 ? 'ew-resize' : 'pointer';
        }
        return;
      }

      if (!this.mainClip) return;
      const t = this.xToTime(x, rect.width);

      if (this.dragMode === 'playhead') {
        this.callbacks.onSeek(t);
      } else if (this.dragMode === 'trim-start') {
        const nextStart = Math.max(0, Math.min(this.trim.end - MIN_TRIM_DURATION, t));
        this.callbacks.onCustomTrimChange(nextStart, this.trim.end);
      } else if (this.dragMode === 'trim-end') {
        const nextEnd = Math.min(
          this.mainClip.duration,
          Math.max(this.trim.start + MIN_TRIM_DURATION, t),
        );
        this.callbacks.onCustomTrimChange(this.trim.start, nextEnd);
      }
    });

    this.canvas.addEventListener('lostpointercapture', () => {
      this.dragMode = 'none';
    });
  }

  public draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(132, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const bg = isDark ? '#0d121d' : '#f1f5f9';
    const laneBg = isDark ? '#141c2c' : '#ffffff';
    const textMuted = isDark ? '#94a3b8' : '#475569';
    const gridStroke = isDark ? 'rgba(148,163,184,0.14)' : 'rgba(71,85,105,0.15)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const padL = 78;
    const padR = 16;
    const rulerH = 22;
    const gap = 6;
    const laneH = Math.floor((h - rulerH - gap * 3) / 2);
    const lane1Y = rulerH + gap;
    const lane2Y = lane1Y + laneH + gap;
    const plotW = Math.max(1, w - padL - padR);

    // Draw lane backgrounds
    ctx.fillStyle = laneBg;
    ctx.beginPath();
    ctx.roundRect(padL, lane1Y, plotW, laneH, 6);
    ctx.roundRect(padL, lane2Y, plotW, laneH, 6);
    ctx.fill();

    // Track labels
    ctx.fillStyle = textMuted;
    ctx.font = '600 11px system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('MAIN', 12, lane1Y + laneH * 0.5);
    ctx.fillText('OVERLAY', 12, lane2Y + laneH * 0.5);

    if (!this.mainClip) {
      ctx.fillStyle = textMuted;
      ctx.font = '500 12.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Upload Main and Overlay video clips above to inspect aligned waveforms',
        padL + plotW * 0.5,
        lane1Y + laneH + gap * 0.5,
      );
      ctx.restore();
      return;
    }

    const { viewEnd } = this.getTimelineSpan();

    // Ruler ticks
    const roughStep = viewEnd / 7;
    const niceSteps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const tickStep = niceSteps.find((s) => s >= roughStep) ?? 60;

    ctx.font = '500 10.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = textMuted;
    ctx.strokeStyle = gridStroke;
    ctx.lineWidth = 1;

    for (let t = 0; t <= viewEnd + 0.001; t += tickStep) {
      const x = this.timeToX(t, w);
      ctx.beginPath();
      ctx.moveTo(x, rulerH - 4);
      ctx.lineTo(x, h - 4);
      ctx.stroke();
      ctx.fillText(formatTimestamp(t, tickStep < 1), x + 3, 11);
    }

    // Main waveform (spans [0, mainDuration])
    if (this.mainClip.waveformPeaks) {
      this.drawPeaksInInterval(
        this.mainClip.waveformPeaks,
        0,
        this.mainClip.duration,
        lane1Y,
        laneH,
        w,
        isDark ? '#38bdf8' : '#0284c7',
      );
    }

    // Overlay waveform shifted by syncOffset (spans [syncOffset, syncOffset + overlayDuration])
    const offset = this.sync?.syncOffset ?? 0;
    if (this.overlayClip) {
      const ovStart = offset;
      const ovEnd = offset + this.overlayClip.duration;
      const x0 = Math.max(padL, this.timeToX(ovStart, w));
      const x1 = Math.min(padL + plotW, this.timeToX(ovEnd, w));

      if (x1 > x0) {
        ctx.fillStyle = isDark ? 'rgba(16, 185, 129, 0.09)' : 'rgba(16, 185, 129, 0.12)';
        ctx.fillRect(x0, lane2Y, x1 - x0, laneH);
      }

      if (this.overlayClip.waveformPeaks) {
        this.drawPeaksInInterval(
          this.overlayClip.waveformPeaks,
          ovStart,
          ovEnd,
          lane2Y,
          laneH,
          w,
          isDark ? '#34d399' : '#059669',
        );
      }
    } else {
      ctx.save();
      ctx.fillStyle = textMuted;
      ctx.font = '500 11.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Optional: Upload 2. Overlay Video (PiP) to combine a second camera angle',
        padL + plotW * 0.5,
        lane2Y + laneH * 0.5,
      );
      ctx.restore();
    }

    // Dim trimmed-out regions outside [trim.start, trim.end]
    const trimStartX = this.timeToX(this.trim.start, w);
    const trimEndX = this.timeToX(this.trim.end, w);
    ctx.fillStyle = isDark ? 'rgba(2, 6, 23, 0.62)' : 'rgba(15, 23, 42, 0.28)';
    if (trimStartX > padL) {
      ctx.fillRect(padL, lane1Y, trimStartX - padL, laneH * 2 + gap);
    }
    if (trimEndX < padL + plotW) {
      ctx.fillRect(trimEndX, lane1Y, padL + plotW - trimEndX, laneH * 2 + gap);
    }

    // Active trim bracket + handles
    ctx.strokeStyle = '#818cf8';
    ctx.lineWidth = 2;
    ctx.strokeRect(trimStartX, lane1Y, Math.max(2, trimEndX - trimStartX), laneH * 2 + gap);

    ctx.fillStyle = '#818cf8';
    ctx.beginPath();
    ctx.roundRect(trimStartX - 4, lane1Y + laneH - 12, 8, 28, 3);
    ctx.roundRect(trimEndX - 4, lane1Y + laneH - 12, 8, 28, 3);
    ctx.fill();

    // Aligned golden Beep Sync marker line
    if (this.sync) {
      const beepX = this.timeToX(this.sync.beepTimeMain, w);
      if (beepX >= padL && beepX <= padL + plotW) {
        ctx.save();
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(beepX, rulerH - 2);
        ctx.lineTo(beepX, h - 3);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#facc15';
        ctx.font = '700 10px system-ui, -apple-system, sans-serif';
        const badgeText = `BEEP ${this.sync.frequencyHz}Hz`;
        const bw = ctx.measureText(badgeText).width + 10;
        const bx = Math.min(padL + plotW - bw, Math.max(padL, beepX - bw * 0.5));
        ctx.beginPath();
        ctx.roundRect(bx, 3, bw, 16, 4);
        ctx.fill();
        ctx.fillStyle = '#0f172a';
        ctx.fillText(badgeText, bx + 5, 11);
        ctx.restore();
      }
    }

    // Playhead
    const playX = this.timeToX(this.currentTime, w);
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, rulerH - 4);
    ctx.lineTo(playX, h - 2);
    ctx.stroke();

    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.moveTo(playX - 5, rulerH - 4);
    ctx.lineTo(playX + 5, rulerH - 4);
    ctx.lineTo(playX, rulerH + 3);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  private drawPeaksInInterval(
    peaks: Float32Array,
    clipStartOnMain: number,
    clipEndOnMain: number,
    laneY: number,
    laneH: number,
    canvasW: number,
    color: string,
  ): void {
    const padL = 78;
    const padR = 16;
    const minX = Math.max(padL, Math.floor(this.timeToX(clipStartOnMain, canvasW)));
    const maxX = Math.min(canvasW - padR, Math.ceil(this.timeToX(clipEndOnMain, canvasW)));
    if (maxX <= minX) return;

    const clipDur = Math.max(0.001, clipEndOnMain - clipStartOnMain);
    const midY = laneY + laneH * 0.5;
    const maxAmp = laneH * 0.44;

    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = 1.25;
    this.ctx.beginPath();

    for (let px = minX; px <= maxX; px += 2) {
      const tMain = this.xToTime(px, canvasW);
      const frac = (tMain - clipStartOnMain) / clipDur;
      if (frac < 0 || frac > 1) continue;
      const idx = Math.min(peaks.length - 1, Math.max(0, Math.floor(frac * peaks.length)));
      const amp = Math.max(1.2, peaks[idx] * maxAmp);
      this.ctx.moveTo(px, midY - amp);
      this.ctx.lineTo(px, midY + amp);
    }

    this.ctx.stroke();
  }
}
