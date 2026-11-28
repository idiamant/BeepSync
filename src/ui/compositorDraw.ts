import type { CornerPreset, LogoPlacement, OverlayPlacement } from '../types';

export interface OverlayBoxPixels {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes exact pixel coordinates of a proportional box inside a container of `stageW x stageH`,
 * preserving `aspect` (`width / height`).
 */
export function computeProportionalBoxPixels(
  stageW: number,
  stageH: number,
  aspect: number,
  normX: number,
  normY: number,
  widthRatio: number,
  minWidthRatio = 0.08,
): OverlayBoxPixels {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.05 ? aspect : 16 / 9;
  const width = Math.min(stageW, Math.max(stageW * minWidthRatio, stageW * widthRatio));
  const height = width / safeAspect;

  let finalW = width;
  let finalH = height;
  if (finalH > stageH * 0.94) {
    finalH = stageH * 0.94;
    finalW = finalH * safeAspect;
  }

  const maxX = Math.max(0, stageW - finalW);
  const maxY = Math.max(0, stageH - finalH);
  const x = Math.max(0, Math.min(maxX, normX * stageW));
  const y = Math.max(0, Math.min(maxY, normY * stageH));

  return { x, y, width: finalW, height: finalH };
}

export function computeOverlayBoxPixels(
  stageW: number,
  stageH: number,
  overlayAspect: number,
  placement: OverlayPlacement,
): OverlayBoxPixels {
  return computeProportionalBoxPixels(
    stageW,
    stageH,
    overlayAspect,
    placement.x,
    placement.y,
    placement.widthRatio,
    0.08,
  );
}

/**
 * Computes exact pixel coordinates of the transparent logo image on the composite stage,
 * anchored either to the full Main Video frame or on top of the Overlay PiP box.
 */
export function computeLogoBoxOnStage(
  stageW: number,
  stageH: number,
  overlayAspect: number,
  overlayPlacement: OverlayPlacement,
  logoAspect: number,
  logoPlacement: LogoPlacement,
): { box: OverlayBoxPixels; anchorRect: OverlayBoxPixels } {
  const anchorRect: OverlayBoxPixels =
    logoPlacement.anchor === 'overlay'
      ? computeOverlayBoxPixels(stageW, stageH, overlayAspect, overlayPlacement)
      : { x: 0, y: 0, width: stageW, height: stageH };

  const local = computeProportionalBoxPixels(
    anchorRect.width,
    anchorRect.height,
    logoAspect,
    logoPlacement.x,
    logoPlacement.y,
    logoPlacement.widthRatio,
    0.04,
  );

  return {
    anchorRect,
    box: {
      x: anchorRect.x + local.x,
      y: anchorRect.y + local.y,
      width: local.width,
      height: local.height,
    },
  };
}

function computePresetNormalizedCoords(
  preset: CornerPreset,
  containerW: number,
  containerH: number,
  boxW: number,
  boxH: number,
  marginRatio = 0.03,
): { x: number; y: number } {
  const marginX = containerW * marginRatio;
  const marginY = containerH * marginRatio;

  let px = 0;
  let py = 0;

  switch (preset) {
    case 'top-left':
      px = marginX;
      py = marginY;
      break;
    case 'top-center':
      px = (containerW - boxW) * 0.5;
      py = marginY;
      break;
    case 'top-right':
      px = containerW - boxW - marginX;
      py = marginY;
      break;
    case 'center':
      px = (containerW - boxW) * 0.5;
      py = (containerH - boxH) * 0.5;
      break;
    case 'bottom-left':
      px = marginX;
      py = containerH - boxH - marginY;
      break;
    case 'bottom-center':
      px = (containerW - boxW) * 0.5;
      py = containerH - boxH - marginY;
      break;
    case 'bottom-right':
      px = containerW - boxW - marginX;
      py = containerH - boxH - marginY;
      break;
  }

  const maxX = Math.max(0, containerW - boxW);
  const maxY = Math.max(0, containerH - boxH);

  return {
    x: containerW > 0 ? Math.max(0, Math.min(maxX, px)) / containerW : 0,
    y: containerH > 0 ? Math.max(0, Math.min(maxY, py)) / containerH : 0,
  };
}

/**
 * Computes normalized (x, y) placement for a named corner/edge/center preset on the Overlay video.
 */
export function applyCornerPreset(
  preset: CornerPreset,
  stageW: number,
  stageH: number,
  overlayAspect: number,
  current: OverlayPlacement,
): OverlayPlacement {
  const box = computeOverlayBoxPixels(stageW, stageH, overlayAspect, current);
  const coords = computePresetNormalizedCoords(
    preset,
    stageW,
    stageH,
    box.width,
    box.height,
    0.03,
  );
  return {
    ...current,
    x: coords.x,
    y: coords.y,
  };
}

/**
 * Computes normalized (x, y) placement for a named preset on the transparent Logo overlay
 * within its selected anchor container (Main frame or Overlay PiP box).
 */
export function applyLogoPreset(
  preset: CornerPreset,
  stageW: number,
  stageH: number,
  overlayAspect: number,
  overlayPlacement: OverlayPlacement,
  logoAspect: number,
  current: LogoPlacement,
): LogoPlacement {
  const { box, anchorRect } = computeLogoBoxOnStage(
    stageW,
    stageH,
    overlayAspect,
    overlayPlacement,
    logoAspect,
    current,
  );
  const coords = computePresetNormalizedCoords(
    preset,
    anchorRect.width,
    anchorRect.height,
    box.width,
    box.height,
    0.03,
  );
  return {
    ...current,
    x: coords.x,
    y: coords.y,
  };
}

export interface LogoRenderSpec {
  source: CanvasImageSource;
  aspect: number;
  placement: LogoPlacement;
}

/**
 * Renders a single composite frame (Main background + styled PiP Overlay + optional transparent Logo)
 * identically on both HTMLCanvasElement and OffscreenCanvas.
 */
export function drawCompositeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  outW: number,
  outH: number,
  mainSource: CanvasImageSource | null,
  overlaySource: CanvasImageSource | null,
  overlayAspect: number,
  placement: OverlayPlacement,
  logo?: LogoRenderSpec | null,
): void {
  ctx.save();
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, outW, outH);

  if (mainSource) {
    ctx.drawImage(mainSource, 0, 0, outW, outH);
  }

  if (overlaySource && placement.opacity > 0.005) {
    const box = computeOverlayBoxPixels(outW, outH, overlayAspect, placement);
    const scaleFactor = outH / 1080;
    const radius = Math.min(
      Math.min(box.width, box.height) * 0.48,
      Math.max(0, placement.borderRadius * scaleFactor),
    );
    const borderPx = Math.max(0, placement.borderWidth * scaleFactor);

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, placement.opacity));

    if (placement.shadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.52)';
      ctx.shadowBlur = Math.max(6, 22 * scaleFactor);
      ctx.shadowOffsetY = Math.max(2, 6 * scaleFactor);
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, radius);
      ctx.fillStyle = '#000';
      ctx.fill();
      ctx.restore();
    }

    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, radius);
    ctx.clip();

    const brightness = placement.brightness ?? 1;
    const hasFilterSupport = 'filter' in ctx && typeof ctx.filter === 'string';
    if (Math.abs(brightness - 1) > 0.005 && hasFilterSupport) {
      ctx.filter = `brightness(${brightness})`;
    }
    ctx.drawImage(overlaySource, box.x, box.y, box.width, box.height);
    if (hasFilterSupport) {
      ctx.filter = 'none';
    } else if (brightness < 0.995) {
      // Fallback darkening pass for older engines without CanvasRenderingContext2D.filter
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.6, 1 - brightness)})`;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    ctx.restore();

    if (borderPx > 0.25) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, placement.opacity));
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, radius);
      ctx.lineWidth = borderPx;
      ctx.strokeStyle = placement.borderColor || '#ffffff';
      ctx.stroke();
      ctx.restore();
    }
  }

  // Draw transparent Logo overlay on top (preserving full alpha channel transparency)
  if (logo && logo.placement.opacity > 0.005) {
    const shouldRenderLogo =
      logo.placement.anchor === 'main' || overlaySource !== null;

    if (shouldRenderLogo) {
      const { box: logoBox } = computeLogoBoxOnStage(
        outW,
        outH,
        overlayAspect,
        placement,
        logo.aspect,
        logo.placement,
      );

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, logo.placement.opacity));
      ctx.drawImage(logo.source, logoBox.x, logoBox.y, logoBox.width, logoBox.height);
      ctx.restore();
    }
  }

  ctx.restore();
}
