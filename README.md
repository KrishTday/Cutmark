# Cutmark

<img src="frontend/public/cutmark-logo-transparent.png" alt="Cutmark logo" width="140">

I wanted a simple video editor that runs right in the browser without having to open a heavy desktop app just to trim a clip, find cuts, or grab captions. Cutmark keeps everything on your device and exports a checked MP4 plus a separate `.srt` file.

**Live:** [cutmark.dev](https://cutmark.dev)

![Cutmark preview](assets/preview.jpg)

## What it does

- **Clean editor layout** — dark workspace with a live timecode up top, a preview stage in the middle, and quick `New` / `Export` buttons.
- **Scenes, captions & details sidebar** — scan for scene cuts (`SCENE_01`, `SCENE_02`…), click any timestamp to jump straight there, edit captions, or check clip details.
- **3-track timeline** — **V1** shows your scene blocks, cut lines, and trim handles, **A1** shows an audio waveform strip, and **T1** shows where your captions sit.
- **Runs locally** — uses WebCodecs when your browser supports it and falls back to FFmpeg WebAssembly, with Whisper Tiny English via Transformers.js for on-device captions.
- **Saves your progress** — autosaves drafts, captions, and your last export in IndexedDB, with undo/redo so you don't lose work on a refresh.

## Stack

- **Frontend:** Next.js, React, TypeScript, Tailwind CSS
- **Video & audio:** WebCodecs, FFmpeg WebAssembly (`@ffmpeg/ffmpeg`)
- **Captions:** Transformers.js + Whisper Tiny English (downloads the first time you use it)
- **Storage:** IndexedDB
- **Hosting:** AWS CDK, S3, CloudFront, GitHub Actions

## Running it locally

```bash
git clone https://github.com/KrishTday/Cutmark.git
cd Cutmark/frontend
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

To run tests, lint, or build:

```bash
npm test
npm run lint
npm run build
```

> Dev and build use Next.js Webpack so the processing workers compile properly as JS.

## License

MIT — see [LICENSE](LICENSE).
