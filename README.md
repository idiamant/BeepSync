# beepsync.org

100% client-side web utility for combining a **Main Video** and a **Picture-in-Picture Overlay Video**, automatically synchronized on a shared electronic beep sound, with optional transparent **Logo Watermark** overlay, exported directly in the browser as a standard `.mp4` file.

## Features

- **Automatic Electronic Beep Synchronization**: Narrowband STFT tonal burst detection (`750–6200 Hz`) + zero-phase bandpass envelope cross-correlation (`~1 ms` accuracy), with dual aligned waveforms, **Play 3s Sync Check**, fine offset nudging (`±5ms` / `±50ms`), and click-on-waveform manual beep picking.
- **Interactive Overlay Placement**: Defaults to **50% Top-Center**; drag and resize the overlay directly on the live preview stage (or use keyboard arrow keys), snap to 7 presets (`Top-Left`, `Top-Center`, `Top-Right`, `Center`, `Bottom-Left`, `Bottom-Center`, `Bottom-Right`), and customize size, corner radius, border, opacity, brightness, and drop shadow.
- **Transparent Logo Overlay**: Defaults to the removable `beepsync.org` watermark (`40%`, **Bottom-Left**), or upload any transparent PNG/WebP/SVG photo, choose whether to locate it on top of the **Main Video** or **Overlay Video (PiP)**, snap to any of the 7 presets or drag/resize freely, and adjust size & opacity.
- **Flexible Timeline Trimming**: Choose **Full Main**, **Overlap Only**, **From Beep**, or **Custom** start/end timestamps.
- **Audio Mixer**: Independent mute toggles and `0–150%` volume sliders for Main Audio (enabled by default) and Overlay Audio (muted by default).
- **Shot Timer & Gunshot Counter Overlay (Export-Only)**: Optional HUD layer (**Bottom-Right** by default) calculated during MP4 export that starts a hundredths-of-a-second running timer at the detected start beep, counts gunshots acoustically on a single primary audio track (using 1024-pt broadband shockwave verification, 35 ms muzzle-blast body gating, and indoor wall/backstop echo rejection, with `Normal`, `Strict`, and `High` sensitivity presets), and automatically freezes the final time on the last shot.
- **Resilient Mobile Session Persistence**: Automatically preserves uploaded videos, sync/layout settings, and the generated MP4 in local `IndexedDB` when switching to another app on iOS/Android, resetting cleanly only when you explicitly refresh the page or click **↺ Start Over**.
- **Hardware-Accelerated Client-Side MP4 Export**: Uses WebCodecs + `mediabunny` (`H.264` + `AAC-LC` with FastStart, plus WebGL2 HDR / Dolby Vision → SDR tone-mapping) with inline result preview and iOS Share Sheet support.

## Quick Start

```bash
pnpm install
pnpm dev
```

## License

Released under the [MIT License](./LICENSE).

