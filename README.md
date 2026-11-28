# beepsync.org

100% client-side web utility for combining a **Main Video** and a **Picture-in-Picture Overlay Video**, automatically synchronized on a shared electronic beep sound, with optional transparent **Logo Watermark** overlay, exported directly in the browser as a standard `.mp4` file.

## Features

- **Automatic Electronic Beep Synchronization**: Narrowband STFT tonal burst detection (`750–6200 Hz`) + zero-phase bandpass envelope cross-correlation (`~1 ms` accuracy), with dual aligned waveforms, **Play 3s Sync Check**, fine offset nudging (`±5ms` / `±50ms`), and click-on-waveform manual beep picking.
- **Interactive Overlay Placement**: Drag and resize the overlay directly on the live preview stage (or use keyboard arrow keys), snap to 7 presets (`Top-Left`, `Top-Center`, `Top-Right`, `Center`, `Bottom-Left`, `Bottom-Center`, `Bottom-Right`), and customize size, corner radius, border, opacity, and drop shadow.
- **Transparent Logo Overlay**: Upload any transparent PNG/WebP/SVG photo (or use the official `beepsync.org` logo), choose whether to locate it on top of the **Main Video** or **Overlay Video (PiP)**, snap to any of the 7 presets or drag/resize freely, and adjust size & opacity.
- **Flexible Timeline Trimming**: Choose **Full Main**, **Overlap Only**, **From Beep**, or **Custom** start/end timestamps.
- **Audio Mixer**: Independent mute toggles and `0–150%` volume sliders for Main Audio (enabled by default) and Overlay Audio (muted by default).
- **Hardware-Accelerated Client-Side MP4 Export**: Uses WebCodecs + `mediabunny` (`H.264` + `AAC-LC` with FastStart) with inline result preview and iOS Share Sheet support.

## Quick Start

```bash
pnpm install
pnpm dev
```

## License

Released under the [MIT License](./LICENSE).

