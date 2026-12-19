# beepsync.org

100% client-side web utility for processing a **single Main Video** or combining a **Main Video + Picture-in-Picture Overlay Video**, automatically synchronized and trimmed on an electronic start beep, with a **Shot Timer, Gunshot Counter, Rolling 4-Shot Splits Table**, and optional transparent **Logo Watermark** — exported directly in the browser as a standard `.mp4` file.

## Features

- **Single-Video & Dual-Camera Modes**:
  - **Single-Video Mode**: Upload just **1. Main Video** to auto-detect the start beep, trim ~2 seconds before the beep, and export with the `beepsync.org` logo, live Shot Timer, Gunshot Counter, and 4-Shot Splits Table (no PiP required).
  - **Dual-Camera PiP Mode**: Add **2. Overlay Video (Optional PiP)** to automatically align both angles on their shared electronic beep (`50% Top-Center` PiP & `Overlap Only` trim by default).
- **Streamlined Upload → Export Flow + Advanced Mode**: Upload your video(s) and click **Export** right away using smart defaults (`Bottom-Left` `beepsync.org` logo, automatic pre-beep / overlap trim, and `Bottom-Right` Shot Timer, Gunshot Counter & Splits Table ON), or toggle **⚙ Advanced Settings** to customize every detail.
- **Automatic Electronic Beep Synchronization**: Narrowband STFT tonal burst detection (`750–6200 Hz`) + zero-phase bandpass envelope cross-correlation (`~1 ms` accuracy), with dual aligned waveforms, **Play 3s Sync Check**, fine offset nudging (`±5ms` / `±50ms`), and click-on-waveform manual beep picking in Advanced Settings.
- **Interactive Overlay Placement**: Defaults to **50% Top-Center**; in Advanced Settings, drag and resize the overlay directly on the live preview stage (or use keyboard arrow keys), snap to 7 presets (`Top-Left`, `Top-Center`, `Top-Right`, `Center`, `Bottom-Left`, `Bottom-Center`, `Bottom-Right`), and customize size, corner radius, border, opacity, brightness, and drop shadow.
- **Transparent Logo Overlay**: Defaults to the removable `beepsync.org` watermark (`40%`, **Bottom-Left**), or upload any transparent PNG/WebP/SVG photo, choose whether to locate it on top of the **Main Video** or **Overlay Video (PiP)**, snap to any of the 7 presets or drag/resize freely, and adjust size & opacity.
- **Flexible Timeline Trimming**: Defaults to **Overlap Only** (the active synced overlap of Main & Overlay), or choose **Full Main**, **From Beep**, or **Custom** start/end timestamps.
- **Audio Mixer**: Independent mute toggles and `0–150%` volume sliders for Main Audio (enabled by default) and Overlay Audio (muted by default).
- **Shot Timer, Gunshot Counter & Rolling 4-Shot Splits Table (On by Default, Export-Only)**: HUD layer (**Bottom-Right**, enabled by default and calculated strictly during MP4 export) that starts a hundredths-of-a-second running timer at the detected start beep, counts gunshots acoustically on a single primary audio track (with `Normal`, `Strict`, and `High` sensitivity presets), displays a rolling last-4 **Shot Splits Table** (`# · SPLIT · TOTAL`, appending each new shot at the bottom and evicting the oldest from the top), and automatically freezes the final time on the last shot.
- **Resilient Mobile Session Persistence**: Automatically preserves uploaded videos, sync/layout settings, and the generated MP4 in local `IndexedDB` when switching to another app on iOS/Android, resetting cleanly only when you explicitly refresh the page or click **↺ Start Over**.
- **Hardware-Accelerated Client-Side MP4 Export**: Uses WebCodecs + `mediabunny` (`H.264` + `AAC-LC` with FastStart, plus WebGL2 HDR / Dolby Vision → SDR tone-mapping) with inline result preview and iOS Share Sheet support.

## Quick Start

```bash
pnpm install
pnpm dev
```

## License

Released under the [MIT License](./LICENSE).

