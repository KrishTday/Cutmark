# Cutmark

<img src="frontend/public/cutmark-logo-transparent.png" alt="Cutmark logo" width="140">

A minimal dark browser-based video editor for trimming clips, detecting scene changes, editing local English captions, and exporting a checked MP4 with `.srt` subtitles — all on your device.

**Try it live:** [cutmark.dev](https://cutmark.dev)

![Cutmark preview](assets/preview.jpg)

## Features

- **NLE Studio Layout**: Clean `#0a0a0a` / `#111111` workspace with a window top bar, live centered timecode, `New` / `Export` controls, and a matte `#050505` preview stage.
- **Icon Rail & Inspector Sidebar**: Switch between **Scenes** (`SCENE_01`, `SCENE_02`… with clickable jump timestamps and snap-to-cut), **Captions** (manual & Whisper-generated cues with `.srt` download), and **Details** (file metadata and export options).
- **3-Track Multi-Track Timeline**:
  - **V1**: Scene block segments, hairline cut markers, draggable trim handles, and exact in/out time fields.
  - **A1**: Audio waveform strip.
  - **T1**: Live caption cue blocks aligned to the ruler.
- **On-Device Processing**: Uses WebCodecs when supported and falls back to FFmpeg WebAssembly, with Whisper Tiny English via Transformers.js for local transcription.
- **Draft Persistence & Undo/Redo**: Autosaves drafts, source clips, captions, and the latest export in IndexedDB so work survives refreshes and failed retries.

## Tech Stack

- **Frontend**: Next.js, React, TypeScript, Tailwind CSS
- **Media**: WebCodecs, FFmpeg WebAssembly (`@ffmpeg/ffmpeg`)
- **Captions**: Transformers.js + Whisper Tiny English (runs locally, downloads on first use)
- **Storage**: IndexedDB
- **Deployment**: AWS CDK, S3, CloudFront, GitHub Actions

## Running Locally

```bash
git clone https://github.com/KrishTday/Cutmark.git
cd Cutmark/frontend
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To run checks:

```bash
npm test
npm run lint
npm run build
```

> Builds and dev mode use Next.js Webpack so processing workers emit as executable JavaScript.

## License

MIT — see [LICENSE](LICENSE).
