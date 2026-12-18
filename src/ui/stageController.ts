import { decodeAudioBufferCached } from '../audio/audioMixer';
import { getOverlayTimeAtMainTime } from '../timeline/trimLogic';
import type {
  AudioMixSettings,
  LogoOverlayInfo,
  LogoPlacement,
  OverlayPlacement,
  TrimSettings,
  VideoClipInfo,
} from '../types';
import {
  computeLogoBoxOnStage,
  computeOverlayBoxPixels,
  drawCompositeFrame,
  type LogoRenderSpec,
} from './compositorDraw';

export interface StageCallbacks {
  onTimeUpdate: (tMain: number, playing: boolean) => void;
  onPlacementChange: (next: OverlayPlacement, announceLabel?: string) => void;
  onLogoPlacementChange: (next: LogoPlacement, announceLabel?: string) => void;
}

interface ManagedMediaState {
  pendingMetadataSeek: number | null;
  queuedSeekAfterSeeking: number | null;
  lastSeekPerfMs: number;
  playInFlight: boolean;
}

function createMutedInlineVideoElement(): HTMLVideoElement {
  const v = document.createElement('video');
  v.defaultMuted = true;
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.preload = 'auto';
  v.disablePictureInPicture = true;
  return v;
}

export class StageController {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly stageWrap: HTMLElement;
  private readonly pipFrame: HTMLElement;
  private readonly dragHandle: HTMLButtonElement;
  private readonly resizeHandle: HTMLButtonElement;

  private readonly logoFrame: HTMLElement;
  private readonly logoDragHandle: HTMLButtonElement;
  private readonly logoResizeHandle: HTMLButtonElement;

  private readonly mainVideo: HTMLVideoElement;
  private readonly overlayVideo: HTMLVideoElement;
  private readonly mainMediaState: ManagedMediaState = {
    pendingMetadataSeek: null,
    queuedSeekAfterSeeking: null,
    lastSeekPerfMs: 0,
    playInFlight: false,
  };
  private readonly overlayMediaState: ManagedMediaState = {
    pendingMetadataSeek: null,
    queuedSeekAfterSeeking: null,
    lastSeekPerfMs: 0,
    playInFlight: false,
  };

  private previewAudioCtx: AudioContext | null = null;
  private mainGainNode: GainNode | null = null;
  private overlayGainNode: GainNode | null = null;
  private activeAudioSources: AudioBufferSourceNode[] = [];
  private audioSessionToken = 0;

  private mainClip: VideoClipInfo | null = null;
  private overlayClip: VideoClipInfo | null = null;
  private logoClip: LogoOverlayInfo | null = null;
  private syncOffset = 0;
  private placement: OverlayPlacement;
  private logoPlacement: LogoPlacement;
  private trim: TrimSettings = { mode: 'overlap-only', start: 0, end: 10, beepPreRoll: 0.5 };
  private interactiveHandlesEnabled = false;
  private audioMix: AudioMixSettings = {
    mainEnabled: true,
    mainVolume: 1,
    overlayEnabled: false,
    overlayVolume: 0.8,
  };

  private masterTime = 0;
  private playStartWallMs = 0;
  private playStartMasterTime = 0;
  private playing = false;
  private suspendedForExport = false;
  private rafId = 0;
  private callbacks: StageCallbacks;

  constructor(
    elements: {
      canvas: HTMLCanvasElement;
      stageWrap: HTMLElement;
      pipFrame: HTMLElement;
      dragHandle: HTMLButtonElement;
      resizeHandle: HTMLButtonElement;
      logoFrame: HTMLElement;
      logoDragHandle: HTMLButtonElement;
      logoResizeHandle: HTMLButtonElement;
    },
    initialPlacement: OverlayPlacement,
    initialLogoPlacement: LogoPlacement,
    callbacks: StageCallbacks,
  ) {
    this.canvas = elements.canvas;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.stageWrap = elements.stageWrap;
    this.pipFrame = elements.pipFrame;
    this.dragHandle = elements.dragHandle;
    this.resizeHandle = elements.resizeHandle;
    this.logoFrame = elements.logoFrame;
    this.logoDragHandle = elements.logoDragHandle;
    this.logoResizeHandle = elements.logoResizeHandle;
    this.placement = { ...initialPlacement };
    this.logoPlacement = { ...initialLogoPlacement };
    this.callbacks = callbacks;

    this.mainVideo = createMutedInlineVideoElement();
    this.overlayVideo = createMutedInlineVideoElement();

    const hiddenVideoHost = document.createElement('div');
    hiddenVideoHost.setAttribute('aria-hidden', 'true');
    hiddenVideoHost.style.cssText =
      'position:absolute;left:0;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;overflow:hidden;';
    hiddenVideoHost.append(this.mainVideo, this.overlayVideo);
    this.stageWrap.appendChild(hiddenVideoHost);

    this.bindVideoEvents();
    this.bindOverlayDragAndResize();
    this.bindLogoDragAndResize();

    const ro = new ResizeObserver(() => {
      this.syncPipFrameDOM();
      this.syncLogoFrameDOM();
    });
    ro.observe(this.stageWrap);
    ro.observe(this.canvas);
  }

  private ensurePreviewAudioContext(): AudioContext | null {
    try {
      if (!this.previewAudioCtx || this.previewAudioCtx.state === 'closed') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.previewAudioCtx = new AudioCtx();
        this.mainGainNode = this.previewAudioCtx.createGain();
        this.overlayGainNode = this.previewAudioCtx.createGain();
        this.mainGainNode.connect(this.previewAudioCtx.destination);
        this.overlayGainNode.connect(this.previewAudioCtx.destination);
        this.applyGainValues();
      }
      if (this.previewAudioCtx.state === 'suspended') {
        void this.previewAudioCtx.resume().catch(() => {});
      }
      return this.previewAudioCtx;
    } catch {
      return null;
    }
  }

  private applyGainValues(): void {
    if (this.mainGainNode) {
      this.mainGainNode.gain.value = this.audioMix.mainEnabled ? this.audioMix.mainVolume : 0;
    }
    if (this.overlayGainNode) {
      this.overlayGainNode.gain.value = this.audioMix.overlayEnabled
        ? this.audioMix.overlayVolume
        : 0;
    }
  }

  private stopPreviewAudioSources(): void {
    this.audioSessionToken++;
    for (const src of this.activeAudioSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already-stopped source
      }
    }
    this.activeAudioSources = [];
  }

  private startPreviewAudioAt(startMainSec: number): void {
    this.stopPreviewAudioSources();
    const ctx = this.ensurePreviewAudioContext();
    if (!ctx || !this.mainClip || !this.mainGainNode || !this.overlayGainNode) return;

    const token = this.audioSessionToken;
    const mainFile = this.mainClip.file;
    const overlayFile = this.overlayClip?.file ?? null;
    const syncOffset = this.syncOffset;
    const requestWallMs = performance.now();

    void Promise.all([
      decodeAudioBufferCached(mainFile),
      overlayFile ? decodeAudioBufferCached(overlayFile) : Promise.resolve(null),
    ]).then(([mainBuf, overlayBuf]) => {
      if (!this.playing || token !== this.audioSessionToken) return;

      const elapsedSinceStart = Math.max(0, (performance.now() - requestWallMs) / 1000);
      const currentMainT = startMainSec + elapsedSinceStart;
      const remainingDur = this.trim.end - currentMainT;
      if (remainingDur <= 0.02) return;

      const nowCtx = ctx.currentTime;

      const scheduleOne = (
        buf: AudioBuffer | null,
        clipStartOnMain: number,
        gainNode: GainNode,
      ) => {
        if (!buf || buf.duration <= 0) return;
        const clipOffset = currentMainT - clipStartOnMain;
        let when = nowCtx;
        let offset = 0;
        let dur = 0;

        if (clipOffset >= 0) {
          if (clipOffset >= buf.duration - 0.005) return;
          offset = clipOffset;
          dur = Math.min(remainingDur, buf.duration - offset);
        } else {
          const delay = -clipOffset;
          if (delay >= remainingDur - 0.005) return;
          when = nowCtx + delay;
          offset = 0;
          dur = Math.min(buf.duration, remainingDur - delay);
        }

        if (dur <= 0.005) return;
        const source = ctx.createBufferSource();
        source.buffer = buf;
        source.connect(gainNode);
        source.start(when, offset, dur);
        this.activeAudioSources.push(source);
      };

      scheduleOne(mainBuf, 0, this.mainGainNode!);
      scheduleOne(overlayBuf, syncOffset, this.overlayGainNode!);
    });
  }

  private safeSeekVideo(
    video: HTMLVideoElement,
    state: ManagedMediaState,
    targetSec: number,
  ): void {
    const clamped = Math.max(0, targetSec);

    if (video.readyState < 1) {
      state.pendingMetadataSeek = clamped;
      return;
    }

    state.pendingMetadataSeek = null;
    const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : clamped;
    const bounded = Math.max(0, Math.min(maxDur, clamped));

    if (Math.abs(video.currentTime - bounded) < 0.012) {
      return;
    }

    if (video.seeking) {
      state.queuedSeekAfterSeeking = bounded;
      return;
    }

    state.queuedSeekAfterSeeking = null;
    state.lastSeekPerfMs = performance.now();
    try {
      video.currentTime = bounded;
    } catch {
      state.pendingMetadataSeek = bounded;
    }
  }

  private bindManagedVideoLifecycle(video: HTMLVideoElement, state: ManagedMediaState): void {
    video.addEventListener('loadedmetadata', () => {
      video.muted = true;
      if (state.pendingMetadataSeek !== null) {
        const target = state.pendingMetadataSeek;
        state.pendingMetadataSeek = null;
        this.safeSeekVideo(video, state, target);
      } else if (video.currentTime === 0) {
        try {
          video.currentTime = 0.001;
        } catch {
          // Ignore
        }
      }
      if (!this.playing) {
        this.renderCurrentFrame();
      }
    });

    video.addEventListener('loadeddata', () => {
      if (!this.playing) {
        this.renderCurrentFrame();
      }
    });

    video.addEventListener('seeked', () => {
      if (state.queuedSeekAfterSeeking !== null) {
        const nextTarget = state.queuedSeekAfterSeeking;
        state.queuedSeekAfterSeeking = null;
        this.safeSeekVideo(video, state, nextTarget);
      }
      if (!this.playing) {
        this.renderCurrentFrame();
      }
    });
  }

  private bindVideoEvents(): void {
    this.bindManagedVideoLifecycle(this.mainVideo, this.mainMediaState);
    this.bindManagedVideoLifecycle(this.overlayVideo, this.overlayMediaState);
  }

  private bindOverlayDragAndResize(): void {
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let hasMoved = false;

    const startDrag = (event: PointerEvent, captureEl: HTMLElement) => {
      if (event.button !== 0 || !this.mainClip || !this.overlayClip) return;
      const rect = this.pipFrame.getBoundingClientRect();
      dragOffsetX = event.clientX - rect.left;
      dragOffsetY = event.clientY - rect.top;
      hasMoved = false;
      captureEl.setPointerCapture(event.pointerId);
      event.preventDefault();
    };

    const moveDrag = (event: PointerEvent, captureEl: HTMLElement) => {
      if (!captureEl.hasPointerCapture(event.pointerId)) return;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

      const nextLeftPx = event.clientX - canvasRect.left - dragOffsetX;
      const nextTopPx = event.clientY - canvasRect.top - dragOffsetY;

      if (!hasMoved) {
        const curLeft = this.placement.x * canvasRect.width;
        const curTop = this.placement.y * canvasRect.height;
        if (Math.hypot(nextLeftPx - curLeft, nextTopPx - curTop) < 3) return;
        hasMoved = true;
        this.dragHandle.classList.add('dragging');
        this.pipFrame.classList.add('dragging');
      }

      this.updateClampedPositionFromCanvasPixels(nextLeftPx, nextTopPx, canvasRect);
    };

    const endDrag = () => {
      const wasDragging = this.pipFrame.classList.contains('dragging');
      this.dragHandle.classList.remove('dragging');
      this.pipFrame.classList.remove('dragging');
      if (wasDragging) {
        this.callbacks.onPlacementChange(this.placement, 'Overlay moved');
      }
    };

    this.dragHandle.addEventListener('pointerdown', (e) => startDrag(e, this.dragHandle));
    this.dragHandle.addEventListener('pointermove', (e) => moveDrag(e, this.dragHandle));
    this.dragHandle.addEventListener('lostpointercapture', endDrag);

    this.pipFrame.addEventListener('pointerdown', (e) => {
      const targetControl = (e.target as HTMLElement).closest('button');
      if (targetControl) return;
      startDrag(e, this.pipFrame);
    });
    this.pipFrame.addEventListener('pointermove', (e) => moveDrag(e, this.pipFrame));
    this.pipFrame.addEventListener('lostpointercapture', endDrag);

    this.dragHandle.addEventListener('keydown', (event) => {
      if (!this.mainClip || !this.overlayClip) return;
      const stepPx = event.shiftKey ? 3 : 15;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

      const curLeft = this.placement.x * canvasRect.width;
      const curTop = this.placement.y * canvasRect.height;

      let dx = 0;
      let dy = 0;
      let dirLabel = '';

      switch (event.key) {
        case 'ArrowLeft':
          dx = -stepPx;
          dirLabel = 'Overlay moved left';
          break;
        case 'ArrowRight':
          dx = stepPx;
          dirLabel = 'Overlay moved right';
          break;
        case 'ArrowUp':
          dy = -stepPx;
          dirLabel = 'Overlay moved up';
          break;
        case 'ArrowDown':
          dy = stepPx;
          dirLabel = 'Overlay moved down';
          break;
        default:
          return;
      }

      event.preventDefault();
      this.updateClampedPositionFromCanvasPixels(curLeft + dx, curTop + dy, canvasRect, dirLabel);
    });

    let resizeStartX = 0;
    let resizeStartRatio = 0.3;

    this.resizeHandle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.mainClip || !this.overlayClip) return;
      resizeStartX = event.clientX;
      resizeStartRatio = this.placement.widthRatio;
      this.resizeHandle.setPointerCapture(event.pointerId);
      this.pipFrame.classList.add('resizing');
      event.preventDefault();
      event.stopPropagation();
    });

    this.resizeHandle.addEventListener('pointermove', (event) => {
      if (!this.resizeHandle.hasPointerCapture(event.pointerId)) return;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1) return;

      const deltaRatio = (event.clientX - resizeStartX) / canvasRect.width;
      const nextRatio = Math.max(0.1, Math.min(0.8, resizeStartRatio + deltaRatio));
      this.setPlacement({ ...this.placement, widthRatio: nextRatio });
      this.callbacks.onPlacementChange(this.placement);
    });

    this.resizeHandle.addEventListener('lostpointercapture', () => {
      if (this.pipFrame.classList.contains('resizing')) {
        this.pipFrame.classList.remove('resizing');
        this.callbacks.onPlacementChange(this.placement, 'Overlay resized');
      }
    });

    this.resizeHandle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 0.02 : -0.02;
      const nextRatio = Math.max(0.1, Math.min(0.8, resizeStartRatio + delta));
      this.setPlacement({ ...this.placement, widthRatio: nextRatio });
      this.callbacks.onPlacementChange(this.placement, 'Overlay resized');
    });
  }

  private bindLogoDragAndResize(): void {
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let hasMoved = false;

    const startLogoDrag = (event: PointerEvent, captureEl: HTMLElement) => {
      if (event.button !== 0 || !this.logoClip) return;
      const rect = this.logoFrame.getBoundingClientRect();
      dragOffsetX = event.clientX - rect.left;
      dragOffsetY = event.clientY - rect.top;
      hasMoved = false;
      captureEl.setPointerCapture(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    };

    const moveLogoDrag = (event: PointerEvent, captureEl: HTMLElement) => {
      if (!captureEl.hasPointerCapture(event.pointerId) || !this.logoClip) return;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

      const stageLeftPx = event.clientX - canvasRect.left - dragOffsetX;
      const stageTopPx = event.clientY - canvasRect.top - dragOffsetY;

      if (!hasMoved) {
        hasMoved = true;
        this.logoDragHandle.classList.add('dragging');
        this.logoFrame.classList.add('dragging');
      }

      this.updateLogoPositionFromStagePixels(stageLeftPx, stageTopPx, canvasRect);
    };

    const endLogoDrag = () => {
      const wasDragging = this.logoFrame.classList.contains('dragging');
      this.logoDragHandle.classList.remove('dragging');
      this.logoFrame.classList.remove('dragging');
      if (wasDragging) {
        this.callbacks.onLogoPlacementChange(this.logoPlacement, 'Logo moved');
      }
    };

    this.logoDragHandle.addEventListener('pointerdown', (e) =>
      startLogoDrag(e, this.logoDragHandle),
    );
    this.logoDragHandle.addEventListener('pointermove', (e) =>
      moveLogoDrag(e, this.logoDragHandle),
    );
    this.logoDragHandle.addEventListener('lostpointercapture', endLogoDrag);

    this.logoFrame.addEventListener('pointerdown', (e) => {
      const targetControl = (e.target as HTMLElement).closest('button');
      if (targetControl) return;
      startLogoDrag(e, this.logoFrame);
    });
    this.logoFrame.addEventListener('pointermove', (e) => moveLogoDrag(e, this.logoFrame));
    this.logoFrame.addEventListener('lostpointercapture', endLogoDrag);

    this.logoDragHandle.addEventListener('keydown', (event) => {
      if (!this.logoClip) return;
      const stepPx = event.shiftKey ? 3 : 12;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

      const { box } = computeLogoBoxOnStage(
        canvasRect.width,
        canvasRect.height,
        this.getOverlayAspect(),
        this.placement,
        this.getLogoAspect(),
        this.logoPlacement,
      );

      let dx = 0;
      let dy = 0;
      let label = '';
      switch (event.key) {
        case 'ArrowLeft':
          dx = -stepPx;
          label = 'Logo moved left';
          break;
        case 'ArrowRight':
          dx = stepPx;
          label = 'Logo moved right';
          break;
        case 'ArrowUp':
          dy = -stepPx;
          label = 'Logo moved up';
          break;
        case 'ArrowDown':
          dy = stepPx;
          label = 'Logo moved down';
          break;
        default:
          return;
      }

      event.preventDefault();
      this.updateLogoPositionFromStagePixels(box.x + dx, box.y + dy, canvasRect, label);
    });

    let resizeStartX = 0;
    let resizeStartRatio = 0.18;

    this.logoResizeHandle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.logoClip) return;
      resizeStartX = event.clientX;
      resizeStartRatio = this.logoPlacement.widthRatio;
      this.logoResizeHandle.setPointerCapture(event.pointerId);
      this.logoFrame.classList.add('resizing');
      event.preventDefault();
      event.stopPropagation();
    });

    this.logoResizeHandle.addEventListener('pointermove', (event) => {
      if (!this.logoResizeHandle.hasPointerCapture(event.pointerId) || !this.logoClip) return;
      const canvasRect = this.canvas.getBoundingClientRect();
      if (canvasRect.width <= 1) return;

      const { anchorRect } = computeLogoBoxOnStage(
        canvasRect.width,
        canvasRect.height,
        this.getOverlayAspect(),
        this.placement,
        this.getLogoAspect(),
        this.logoPlacement,
      );

      const deltaRatio = (event.clientX - resizeStartX) / Math.max(1, anchorRect.width);
      const nextRatio = Math.max(0.04, Math.min(0.65, resizeStartRatio + deltaRatio));
      this.setLogoPlacement({ ...this.logoPlacement, widthRatio: nextRatio });
      this.callbacks.onLogoPlacementChange(this.logoPlacement);
    });

    this.logoResizeHandle.addEventListener('lostpointercapture', () => {
      if (this.logoFrame.classList.contains('resizing')) {
        this.logoFrame.classList.remove('resizing');
        this.callbacks.onLogoPlacementChange(this.logoPlacement, 'Logo resized');
      }
    });
  }

  private updateClampedPositionFromCanvasPixels(
    leftPx: number,
    topPx: number,
    canvasRect: DOMRect,
    announceLabel?: string,
  ): void {
    const overlayAspect = this.getOverlayAspect();
    const box = computeOverlayBoxPixels(
      canvasRect.width,
      canvasRect.height,
      overlayAspect,
      this.placement,
    );
    const maxLeft = Math.max(0, canvasRect.width - box.width);
    const maxTop = Math.max(0, canvasRect.height - box.height);

    const clampedLeft = Math.max(0, Math.min(maxLeft, leftPx));
    const clampedTop = Math.max(0, Math.min(maxTop, topPx));

    this.placement = {
      ...this.placement,
      x: clampedLeft / canvasRect.width,
      y: clampedTop / canvasRect.height,
    };

    this.syncPipFrameDOM();
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
    this.callbacks.onPlacementChange(this.placement, announceLabel);
  }

  private updateLogoPositionFromStagePixels(
    stageLeftPx: number,
    stageTopPx: number,
    canvasRect: DOMRect,
    announceLabel?: string,
  ): void {
    const { box, anchorRect } = computeLogoBoxOnStage(
      canvasRect.width,
      canvasRect.height,
      this.getOverlayAspect(),
      this.placement,
      this.getLogoAspect(),
      this.logoPlacement,
    );

    const localLeft = stageLeftPx - anchorRect.x;
    const localTop = stageTopPx - anchorRect.y;
    const maxLocalLeft = Math.max(0, anchorRect.width - box.width);
    const maxLocalTop = Math.max(0, anchorRect.height - box.height);

    const clampedLeft = Math.max(0, Math.min(maxLocalLeft, localLeft));
    const clampedTop = Math.max(0, Math.min(maxLocalTop, localTop));

    this.logoPlacement = {
      ...this.logoPlacement,
      x: anchorRect.width > 0 ? clampedLeft / anchorRect.width : 0,
      y: anchorRect.height > 0 ? clampedTop / anchorRect.height : 0,
    };

    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
    this.callbacks.onLogoPlacementChange(this.logoPlacement, announceLabel);
  }

  public getOverlayAspect(): number {
    if (!this.overlayClip || this.overlayClip.height <= 0) return 16 / 9;
    return this.overlayClip.width / this.overlayClip.height;
  }

  public getLogoAspect(): number {
    if (!this.logoClip || this.logoClip.height <= 0) return 3;
    return this.logoClip.width / this.logoClip.height;
  }

  private resetMediaState(state: ManagedMediaState): void {
    state.pendingMetadataSeek = null;
    state.queuedSeekAfterSeeking = null;
    state.lastSeekPerfMs = 0;
    state.playInFlight = false;
  }

  public setClips(mainClip: VideoClipInfo | null, overlayClip: VideoClipInfo | null): void {
    this.suspendedForExport = false;
    this.pause();

    if (this.mainClip?.url !== mainClip?.url) {
      this.resetMediaState(this.mainMediaState);
      this.mainVideo.src = mainClip ? mainClip.url : '';
      if (mainClip) this.mainVideo.load();
    }
    if (this.overlayClip?.url !== overlayClip?.url) {
      this.resetMediaState(this.overlayMediaState);
      this.overlayVideo.src = overlayClip ? overlayClip.url : '';
      if (overlayClip) this.overlayVideo.load();
    }

    this.mainClip = mainClip;
    this.overlayClip = overlayClip;
    this.masterTime = 0;

    if (mainClip) {
      const maxPreviewEdge = 1280;
      const scale = Math.min(1, maxPreviewEdge / Math.max(mainClip.width, mainClip.height));
      this.canvas.width = Math.max(2, Math.round((mainClip.width * scale) / 2) * 2);
      this.canvas.height = Math.max(2, Math.round((mainClip.height * scale) / 2) * 2);
      this.canvas.style.aspectRatio = `${mainClip.width} / ${mainClip.height}`;
    } else {
      this.canvas.width = 960;
      this.canvas.height = 540;
      this.canvas.style.aspectRatio = '16 / 9';
    }

    this.pipFrame.hidden = !this.interactiveHandlesEnabled || !(mainClip && overlayClip);
    this.syncPipFrameDOM();
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
  }

  public setLogoClip(logo: LogoOverlayInfo | null): void {
    this.logoClip = logo;
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
  }

  public setLogoPlacement(next: LogoPlacement): void {
    const { box, anchorRect } = computeLogoBoxOnStage(
      this.canvas.width,
      this.canvas.height,
      this.getOverlayAspect(),
      this.placement,
      this.getLogoAspect(),
      next,
    );
    const maxLocalX = Math.max(0, anchorRect.width - box.width);
    const maxLocalY = Math.max(0, anchorRect.height - box.height);
    this.logoPlacement = {
      ...next,
      x:
        anchorRect.width > 0
          ? Math.max(0, Math.min(maxLocalX, next.x * anchorRect.width)) / anchorRect.width
          : next.x,
      y:
        anchorRect.height > 0
          ? Math.max(0, Math.min(maxLocalY, next.y * anchorRect.height)) / anchorRect.height
          : next.y,
    };
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
  }

  public setSyncOffset(offset: number): void {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.syncOffset = offset;
    this.syncVideoElementToTarget(
      this.overlayVideo,
      this.overlayMediaState,
      this.overlayClip
        ? getOverlayTimeAtMainTime(this.masterTime, this.syncOffset, this.overlayClip.duration)
        : null,
      true,
    );
    this.renderCurrentFrame();
  }

  public setPlacement(next: OverlayPlacement): void {
    const overlayAspect = this.getOverlayAspect();
    const box = computeOverlayBoxPixels(
      this.canvas.width,
      this.canvas.height,
      overlayAspect,
      next,
    );
    const maxX = Math.max(0, this.canvas.width - box.width);
    const maxY = Math.max(0, this.canvas.height - box.height);
    this.placement = {
      ...next,
      x:
        this.canvas.width > 0
          ? Math.max(0, Math.min(maxX, next.x * this.canvas.width)) / this.canvas.width
          : next.x,
      y:
        this.canvas.height > 0
          ? Math.max(0, Math.min(maxY, next.y * this.canvas.height)) / this.canvas.height
          : next.y,
    };
    this.syncPipFrameDOM();
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
  }

  public setTrim(trim: TrimSettings): void {
    this.trim = { ...trim };
    if (this.masterTime < trim.start - 0.02 || this.masterTime > trim.end + 0.02) {
      this.seek(trim.start);
    }
  }

  public setAudioMix(mix: AudioMixSettings): void {
    this.audioMix = { ...mix };
    this.applyGainValues();
  }

  public seek(tMain: number): void {
    if (!this.mainClip) return;
    if (this.playing) {
      this.pause();
    }
    const clamped = Math.max(0, Math.min(this.mainClip.duration, tMain));
    this.masterTime = clamped;
    this.safeSeekVideo(this.mainVideo, this.mainMediaState, clamped);
    const tOv = this.overlayClip
      ? getOverlayTimeAtMainTime(clamped, this.syncOffset, this.overlayClip.duration)
      : null;
    if (tOv !== null) {
      this.safeSeekVideo(this.overlayVideo, this.overlayMediaState, tOv);
    }
    this.syncLogoFrameDOM();
    this.renderCurrentFrame();
    this.callbacks.onTimeUpdate(clamped, false);
  }

  public togglePlay(): void {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  public play(): void {
    if (!this.mainClip || this.playing) return;

    let startT = this.masterTime;
    if (startT < this.trim.start - 0.02 || startT >= this.trim.end - 0.05) {
      startT = this.trim.start;
    }

    this.masterTime = startT;
    this.playStartMasterTime = startT;
    this.playStartWallMs = performance.now();
    this.playing = true;

    this.mainVideo.muted = true;
    this.overlayVideo.muted = true;

    this.safeSeekVideo(this.mainVideo, this.mainMediaState, startT);
    this.startMutedVideoIfNeeded(this.mainVideo, this.mainMediaState);

    if (this.overlayClip) {
      const tOv = getOverlayTimeAtMainTime(startT, this.syncOffset, this.overlayClip.duration);
      if (tOv !== null) {
        this.safeSeekVideo(this.overlayVideo, this.overlayMediaState, tOv);
        this.startMutedVideoIfNeeded(this.overlayVideo, this.overlayMediaState);
      } else {
        this.safeSeekVideo(this.overlayVideo, this.overlayMediaState, 0);
      }
    }

    this.startPreviewAudioAt(startT);
    this.callbacks.onTimeUpdate(startT, true);

    const tick = () => {
      if (!this.playing || !this.mainClip) return;

      const elapsedSec = (performance.now() - this.playStartWallMs) / 1000;
      const tMain = this.playStartMasterTime + elapsedSec;

      if (tMain >= this.trim.end) {
        this.pause();
        this.seek(this.trim.start);
        return;
      }

      this.masterTime = tMain;

      this.syncVideoElementToTarget(this.mainVideo, this.mainMediaState, tMain, false);
      const tOv = this.overlayClip
        ? getOverlayTimeAtMainTime(tMain, this.syncOffset, this.overlayClip.duration)
        : null;
      this.syncVideoElementToTarget(this.overlayVideo, this.overlayMediaState, tOv, false);

      this.syncLogoFrameDOM();
      this.renderCurrentFrame();
      this.callbacks.onTimeUpdate(tMain, true);
      this.rafId = requestAnimationFrame(tick);
    };

    cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame(tick);
  }

  private startMutedVideoIfNeeded(video: HTMLVideoElement, state: ManagedMediaState): void {
    if (!video.paused || state.playInFlight) return;
    video.muted = true;
    state.playInFlight = true;
    void video
      .play()
      .catch(() => {})
      .finally(() => {
        state.playInFlight = false;
      });
  }

  private syncVideoElementToTarget(
    video: HTMLVideoElement,
    state: ManagedMediaState,
    targetTime: number | null,
    forceSeek: boolean,
  ): void {
    if (targetTime === null) {
      if (!video.paused && !state.playInFlight) {
        video.pause();
        video.playbackRate = 1;
      }
      return;
    }

    if (forceSeek || !this.playing) {
      this.safeSeekVideo(video, state, targetTime);
      return;
    }

    if (video.seeking || state.playInFlight) {
      return;
    }

    const now = performance.now();
    const drift = targetTime - video.currentTime;

    if (video.paused) {
      if (Math.abs(drift) > 0.12 && now - state.lastSeekPerfMs > 400) {
        this.safeSeekVideo(video, state, targetTime);
      }
      this.startMutedVideoIfNeeded(video, state);
      return;
    }

    if (Math.abs(drift) > 0.45 && now - state.lastSeekPerfMs > 650) {
      video.playbackRate = 1;
      this.safeSeekVideo(video, state, targetTime);
    } else if (Math.abs(drift) > 0.03) {
      video.playbackRate = Math.max(0.88, Math.min(1.12, 1 + drift * 0.7));
    } else if (video.playbackRate !== 1) {
      video.playbackRate = 1;
    }
  }

  public pause(): void {
    this.playing = false;
    cancelAnimationFrame(this.rafId);
    this.stopPreviewAudioSources();
    this.mainVideo.pause();
    this.overlayVideo.pause();
    this.mainVideo.playbackRate = 1;
    this.overlayVideo.playbackRate = 1;
    if (!this.suspendedForExport) {
      this.renderCurrentFrame();
    }
    this.callbacks.onTimeUpdate(this.masterTime, false);
  }

  /**
   * Releases live `<video>` hardware decoder pipelines (iOS/macOS VideoToolbox slots) before
   * WebCodecs MP4 export begins, keeping the last painted frame visible on the preview canvas.
   */
  public suspendForExport(): void {
    this.pause();
    if (this.suspendedForExport) return;
    this.suspendedForExport = true;
    void this.previewAudioCtx?.suspend().catch(() => {});

    this.resetMediaState(this.mainMediaState);
    this.resetMediaState(this.overlayMediaState);
    this.mainVideo.removeAttribute('src');
    this.mainVideo.load();
    this.overlayVideo.removeAttribute('src');
    this.overlayVideo.load();
  }

  /**
   * Re-attaches `<video>` preview sources after WebCodecs MP4 export finishes or cancels.
   */
  public resumeAfterExport(): void {
    if (!this.suspendedForExport) return;
    this.suspendedForExport = false;

    if (this.mainClip) {
      this.resetMediaState(this.mainMediaState);
      this.mainVideo.src = this.mainClip.url;
      this.mainVideo.load();
    }
    if (this.overlayClip) {
      this.resetMediaState(this.overlayMediaState);
      this.overlayVideo.src = this.overlayClip.url;
      this.overlayVideo.load();
    }
    if (this.mainClip) {
      this.seek(this.masterTime);
    }
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public getCurrentTime(): number {
    return this.masterTime;
  }

  public setInteractiveHandlesEnabled(enabled: boolean): void {
    this.interactiveHandlesEnabled = enabled;
    this.syncPipFrameDOM();
    this.syncLogoFrameDOM();
  }

  public syncPipFrameDOM(): void {
    if (!this.interactiveHandlesEnabled || !this.mainClip || !this.overlayClip) {
      this.pipFrame.hidden = true;
      return;
    }
    this.pipFrame.hidden = false;

    const wrapRect = this.stageWrap.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

    const box = computeOverlayBoxPixels(
      canvasRect.width,
      canvasRect.height,
      this.getOverlayAspect(),
      this.placement,
    );

    const offsetLeft = canvasRect.left - wrapRect.left + box.x;
    const offsetTop = canvasRect.top - wrapRect.top + box.y;

    this.pipFrame.style.left = `${offsetLeft}px`;
    this.pipFrame.style.top = `${offsetTop}px`;
    this.pipFrame.style.width = `${box.width}px`;
    this.pipFrame.style.height = `${box.height}px`;
  }

  public syncLogoFrameDOM(): void {
    const canShowLogo =
      this.interactiveHandlesEnabled &&
      Boolean(this.mainClip && this.logoClip) &&
      (this.logoPlacement.anchor === 'main' || Boolean(this.overlayClip));

    if (!canShowLogo) {
      this.logoFrame.hidden = true;
      return;
    }
    this.logoFrame.hidden = false;

    const wrapRect = this.stageWrap.getBoundingClientRect();
    const canvasRect = this.canvas.getBoundingClientRect();
    if (canvasRect.width <= 1 || canvasRect.height <= 1) return;

    const { box } = computeLogoBoxOnStage(
      canvasRect.width,
      canvasRect.height,
      this.getOverlayAspect(),
      this.placement,
      this.getLogoAspect(),
      this.logoPlacement,
    );

    const offsetLeft = canvasRect.left - wrapRect.left + box.x;
    const offsetTop = canvasRect.top - wrapRect.top + box.y;

    this.logoFrame.style.left = `${offsetLeft}px`;
    this.logoFrame.style.top = `${offsetTop}px`;
    this.logoFrame.style.width = `${box.width}px`;
    this.logoFrame.style.height = `${box.height}px`;
  }

  public renderCurrentFrame(): void {
    if (this.suspendedForExport && this.mainClip) {
      return;
    }
    const outW = this.canvas.width;
    const outH = this.canvas.height;

    if (!this.mainClip) {
      this.ctx.fillStyle = '#0b0f17';
      this.ctx.fillRect(0, 0, outW, outH);
      return;
    }

    const tMain = this.masterTime;
    const mainReady = this.mainClip && this.mainVideo.readyState >= 2 ? this.mainVideo : null;

    let overlayReady: CanvasImageSource | null = null;
    if (this.overlayClip) {
      const tOv = getOverlayTimeAtMainTime(tMain, this.syncOffset, this.overlayClip.duration);
      if (tOv !== null && this.overlayVideo.readyState >= 2) {
        overlayReady = this.overlayVideo;
      }
    }

    const logoSpec: LogoRenderSpec | null = this.logoClip
      ? {
          source: this.logoClip.image,
          aspect: this.getLogoAspect(),
          placement: this.logoPlacement,
        }
      : null;

    drawCompositeFrame(
      this.ctx,
      outW,
      outH,
      mainReady,
      overlayReady,
      this.getOverlayAspect(),
      this.placement,
      logoSpec,
    );
  }
}
