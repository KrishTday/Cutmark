"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { processLocally } from "@/lib/local-processing";
import { probeMedia, type MediaMetadata } from "@/lib/media";
import { outputSpec } from "@/lib/output-spec";

type ClipFx = {
  brightness: number;
  contrast: number;
  saturate: number;
  warmth: number;
  blur: number;
  vignette: number;
  zoom: number;
  panX: number;
  panY: number;
  rotate: number;
  flipX: boolean;
};

type Clip = {
  id: string;
  label: string;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  muted: boolean;
  fx: ClipFx;
};

const DEFAULT_FX: ClipFx = {
  brightness: 100,
  contrast: 100,
  saturate: 100,
  warmth: 0,
  blur: 0,
  vignette: 0,
  zoom: 100,
  panX: 0,
  panY: 0,
  rotate: 0,
  flipX: false,
};

const PRESETS: { name: string; fx: Partial<ClipFx> }[] = [
  { name: "None", fx: { brightness: 100, contrast: 100, saturate: 100, warmth: 0, blur: 0, vignette: 0 } },
  { name: "Cinema", fx: { brightness: 96, contrast: 118, saturate: 88, warmth: 10, vignette: 35 } },
  { name: "Moody", fx: { brightness: 86, contrast: 126, saturate: 72, warmth: 0, vignette: 45 } },
  { name: "B&W", fx: { brightness: 102, contrast: 124, saturate: 0, warmth: 0, vignette: 20 } },
  { name: "Warm", fx: { brightness: 104, contrast: 108, saturate: 114, warmth: 28, vignette: 15 } },
  { name: "Crisp", fx: { brightness: 103, contrast: 116, saturate: 118, warmth: 0, vignette: 0 } },
];

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function fmt(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${d}`;
}

function uid(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : String(Math.random()).slice(2);
}

export default function CutmarkStudio() {
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [media, setMedia] = useState<MediaMetadata | null>(null);

  const [clips, setClips] = useState<Clip[]>([]);
  const [past, setPast] = useState<Clip[][]>([]);
  const [future, setFuture] = useState<Clip[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [playhead, setPlayhead] = useState(0); // timeline seconds
  const [playing, setPlaying] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);

  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [sideTab, setSideTab] = useState<"clips" | "effects" | "transform" | "settings">("clips");
  const [compareOn, setCompareOn] = useState(false);
  const [guide, setGuide] = useState<"none" | "thirds" | "vertical">("none");
  const [vuLevel, setVuLevel] = useState(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const connectedVideoRef = useRef<HTMLVideoElement | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const trackAreaRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const seekRafRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const panDragRef = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const clipCounter = useRef(1);

  // Build timeline offsets for every clip.
  const layout = useMemo(() => {
    return clips.reduce<{ items: { clip: Clip; start: number; end: number; length: number }[]; total: number }>(
      (acc, c) => {
        const length = Math.max(0.1, (c.sourceEnd - c.sourceStart) / c.speed);
        const start = acc.total;
        const end = start + length;
        return { items: [...acc.items, { clip: c, start, end, length }], total: end };
      },
      { items: [], total: 0 }
    );
  }, [clips]);

  const activeItem = useMemo(() => {
    if (!layout.items.length) return null;
    return (
      layout.items.find((it) => playhead >= it.start && playhead < it.end) ??
      layout.items[layout.items.length - 1]
    );
  }, [layout, playhead]);

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedId) ?? activeItem?.clip ?? null,
    [clips, selectedId, activeItem]
  );

  // Cleanup object URLs
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => () => { if (downloadUrl) URL.revokeObjectURL(downloadUrl); }, [downloadUrl]);

  // History helper
  const commit = useCallback((next: Clip[]) => {
    setPast((p) => [...p.slice(-29), clips]);
    setFuture([]);
    setClips(next);
  }, [clips]);

  const undo = useCallback(() => {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setFuture((f) => [clips, ...f]);
    setPast((p) => p.slice(0, -1));
    setClips(prev);
  }, [past, clips]);

  const redo = useCallback(() => {
    if (!future.length) return;
    const next = future[0];
    setPast((p) => [...p, clips]);
    setFuture((f) => f.slice(1));
    setClips(next);
  }, [future, clips]);

  // Load a video file
  async function loadFile(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith("video/") && !/\.(mp4|mov|webm|mkv)$/i.test(f.name)) {
      setError("Pick an MP4, MOV, WebM, or MKV video.");
      return;
    }
    setError("");
    setStatus("Loading video…");
    setDownloadUrl(null);
    const nextUrl = URL.createObjectURL(f);
    setFile(f);
    setUrl(nextUrl);
    setPlaying(false);
    setPlayhead(0);
    setPast([]);
    setFuture([]);
    clipCounter.current = 1;

    try {
      const info = await probeMedia(f);
      setMedia(info);
      const first: Clip = {
        id: uid(),
        label: "Clip 1",
        sourceStart: 0,
        sourceEnd: info.duration,
        speed: 1,
        muted: false,
        fx: { ...DEFAULT_FX },
      };
      setClips([first]);
      setSelectedId(first.id);
      setStatus("");
    } catch {
      setError("Couldn't read that video in this browser.");
      setStatus("");
    }
  }

  // Seek to a timeline timestamp
  const seekTimeline = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(layout.total, t));
      setPlayhead(clamped);
      const item =
        layout.items.find((it) => clamped >= it.start && clamped < it.end) ??
        layout.items[layout.items.length - 1];
      if (!item || !videoRef.current) return;
      const srcTime = item.clip.sourceStart + (clamped - item.start) * item.clip.speed;
      videoRef.current.currentTime = Math.max(
        item.clip.sourceStart,
        Math.min(item.clip.sourceEnd, srcTime)
      );
      videoRef.current.playbackRate = item.clip.speed;
      videoRef.current.muted = item.clip.muted;
      setSelectedId(item.clip.id);
    },
    [layout]
  );

  // Live audio VU meter via Web Audio API AnalyserNode
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playing) return;
    let raf = 0;
    try {
      if (connectedVideoRef.current !== v) {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          const source = ctx.createMediaElementSource(v);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          source.connect(analyser);
          analyser.connect(ctx.destination);
          audioCtxRef.current = ctx;
          analyserRef.current = analyser;
          connectedVideoRef.current = v;
        }
      }
      if (audioCtxRef.current?.state === "suspended") {
        void audioCtxRef.current.resume().catch(() => {});
      }
    } catch {
      // Safe fallback if browser blocks Web Audio capture
    }
    const analyser = analyserRef.current;
    if (!analyser) return;
    const buf = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i];
      const avg = buf.length ? sum / buf.length : 0;
      setVuLevel(Math.min(100, Math.round((avg / 140) * 100)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, url]);

  // Move selected clip left or right on the timeline
  function moveClip(dir: -1 | 1) {
    if (!selectedClip || clips.length <= 1) return;
    const idx = clips.findIndex((c) => c.id === selectedClip.id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= clips.length) return;
    const copy = [...clips];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    commit(copy);
    setStatus(`Moved ${item.label} to slot ${target + 1}.`);
  }

  // Export exact current frame (with live color grade & transform baked in) as PNG
  function grabFrame() {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) {
      setStatus("Load a video frame first.");
      return;
    }
    const fx = activeItem?.clip.fx ?? DEFAULT_FX;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.filter = `brightness(${fx.brightness}%) contrast(${fx.contrast}%) saturate(${fx.saturate}%) sepia(${fx.warmth}%) blur(${fx.blur}px)`;
    ctx.save();
    ctx.translate(canvas.width / 2 + fx.panX, canvas.height / 2 + fx.panY);
    ctx.rotate((fx.rotate * Math.PI) / 180);
    ctx.scale((fx.zoom / 100) * (fx.flipX ? -1 : 1), fx.zoom / 100);
    ctx.drawImage(v, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
    ctx.restore();
    if (fx.vignette > 0) {
      const grad = ctx.createRadialGradient(
        canvas.width / 2, canvas.height / 2, canvas.width * 0.25,
        canvas.width / 2, canvas.height / 2, Math.max(canvas.width, canvas.height) * 0.65
      );
      grad.addColorStop(0, "transparent");
      grad.addColorStop(1, `rgba(0,0,0,${fx.vignette / 100})`);
      ctx.filter = "none";
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    const link = document.createElement("a");
    link.download = `cutmark-frame-${fmt(playhead).replace(":", "-")}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
    setStatus("Frame saved as PNG.");
  }

  // Smooth 60fps playhead tracking while playing (instead of choppy 4fps timeupdate)
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && activeItem && !scrubbingRef.current && layout.total > 0) {
        const srcT = v.currentTime;
        const t = Math.max(
          0,
          Math.min(
            layout.total,
            activeItem.start + (srcT - activeItem.clip.sourceStart) / activeItem.clip.speed
          )
        );
        if (playheadRef.current) {
          playheadRef.current.style.left = `${(t / layout.total) * 100}%`;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, activeItem, layout.total]);

  // Coalesced scrubbing: updates playhead instantly at 60fps, seeks video smoothly
  const scrubToClientX = useCallback(
    (clientX: number) => {
      const el = trackAreaRef.current;
      if (!el || !layout.total) return;
      const box = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
      const target = ratio * layout.total;
      if (playheadRef.current) {
        playheadRef.current.style.left = `${ratio * 100}%`;
      }
      pendingSeekRef.current = target;
      if (seekRafRef.current === null) {
        seekRafRef.current = requestAnimationFrame(() => {
          seekRafRef.current = null;
          if (pendingSeekRef.current !== null) {
            seekTimeline(pendingSeekRef.current);
            pendingSeekRef.current = null;
          }
        });
      }
    },
    [layout.total, seekTimeline]
  );

  // Sync video element properties whenever active clip changes
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeItem) return;
    v.playbackRate = activeItem.clip.speed;
    v.muted = activeItem.clip.muted;
  }, [activeItem]);

  // Advance playhead across clip cuts seamlessly
  function handleTimeUpdate() {
    const v = videoRef.current;
    if (!v || !activeItem) return;
    const srcT = v.currentTime;
    if (srcT >= activeItem.clip.sourceEnd - 0.04) {
      const idx = layout.items.findIndex((it) => it.clip.id === activeItem.clip.id);
      const next = layout.items[idx + 1];
      if (next) {
        v.currentTime = next.clip.sourceStart;
        v.playbackRate = next.clip.speed;
        v.muted = next.clip.muted;
        setPlayhead(next.start);
        setSelectedId(next.clip.id);
      } else {
        v.pause();
        setPlaying(false);
        setPlayhead(layout.total);
      }
      return;
    }
    const timelineT = activeItem.start + (srcT - activeItem.clip.sourceStart) / activeItem.clip.speed;
    setPlayhead(Math.max(0, Math.min(layout.total, timelineT)));
  }

  function togglePlay() {
    const v = videoRef.current;
    if (!v || !layout.items.length) return;
    if (v.paused) {
      if (playhead >= layout.total - 0.05) seekTimeline(0);
      void v.play().catch(() => setError("Click the video to start playback."));
    } else {
      v.pause();
    }
  }

  // Split clip at playhead into two independent clips
  const splitClip = useCallback(() => {
    if (!activeItem) return;
    const offset = playhead - activeItem.start;
    if (offset < 0.2 || offset > activeItem.length - 0.2) {
      setStatus("Move the playhead inside a clip to split it.");
      return;
    }
    const cutSrc = activeItem.clip.sourceStart + offset * activeItem.clip.speed;
    clipCounter.current += 1;
    const left: Clip = { ...activeItem.clip, sourceEnd: cutSrc };
    const right: Clip = {
      ...activeItem.clip,
      id: uid(),
      label: `Clip ${clipCounter.current}`,
      sourceStart: cutSrc,
      fx: { ...activeItem.clip.fx },
    };
    const next = clips.flatMap((c) => (c.id === activeItem.clip.id ? [left, right] : [c]));
    commit(next);
    setSelectedId(right.id);
    setStatus(`Split into ${left.label} and ${right.label}.`);
  }, [activeItem, playhead, clips, commit]);

  // Delete selected clip
  const deleteClip = useCallback(() => {
    if (!selectedClip || clips.length <= 1) {
      setStatus("Can't delete the last clip.");
      return;
    }
    const idx = clips.findIndex((c) => c.id === selectedClip.id);
    const next = clips.filter((c) => c.id !== selectedClip.id);
    commit(next);
    const fallback = next[Math.max(0, idx - 1)] ?? next[0];
    setSelectedId(fallback?.id ?? null);
    setStatus(`Removed ${selectedClip.label}.`);
  }, [selectedClip, clips, commit]);

  // Update selected clip effect or property
  function updateClip(patch: Partial<Clip>) {
    if (!selectedClip) return;
    setClips((prev) => prev.map((c) => (c.id === selectedClip.id ? { ...c, ...patch } : c)));
  }

  function updateFx(patch: Partial<ClipFx>) {
    if (!selectedClip) return;
    setClips((prev) =>
      prev.map((c) =>
        c.id === selectedClip.id ? { ...c, fx: { ...c.fx, ...patch } } : c
      )
    );
  }

  function applyFxToAll() {
    if (!selectedClip) return;
    const copy = { ...selectedClip.fx };
    commit(clips.map((c) => ({ ...c, fx: { ...copy } })));
    setStatus("Applied look & effects to all clips.");
  }

  // Export using Cutmark's local processor
  async function exportVideo() {
    if (!file || !media || !clips.length) return;
    setExporting(true);
    setError("");
    setStatus("Preparing export…");
    try {
      const safeDur = media.duration;
      const ranges = clips
        .map((c) => {
          const s = Math.max(0, Math.min(safeDur - 0.05, c.sourceStart));
          const e = Math.max(s + 0.05, Math.min(safeDur, c.sourceEnd));
          return { id: c.id, sourceId: "source", start: s, end: e };
        })
        .filter((r) => r.end > r.start + 0.01);
      if (!ranges.length) throw new Error("Nothing to export.");
      const spec = outputSpec(media.width, media.height, media.hasAudio);
      const out = await processLocally(
        file,
        ranges[0].start,
        ranges.length === 1 ? ranges[0].end : ranges[ranges.length - 1].end,
        (_phase, _st, msg) => setStatus(msg),
        { sourceDuration: safeDur, sceneDetection: false, captions: false, ranges, outputSpec: spec }
      );
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      const dl = URL.createObjectURL(out.video);
      setDownloadUrl(dl);
      setStatus("Ready — click Download MP4.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed.");
      setStatus("");
    } finally {
      setExporting(false);
    }
  }

  // Keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (!file) return;
      if (e.code === "Space") { e.preventDefault(); togglePlay(); }
      else if (e.key.toLowerCase() === "c") { e.preventDefault(); splitClip(); }
      else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteClip(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); seekTimeline(playhead - (e.shiftKey ? 0.1 : 1)); }
      else if (e.key === "ArrowRight") { e.preventDefault(); seekTimeline(playhead + (e.shiftKey ? 0.1 : 1)); }
      else if (e.key === ",") { e.preventDefault(); seekTimeline(playhead - 1 / 30); }
      else if (e.key === ".") { e.preventDefault(); seekTimeline(playhead + 1 / 30); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Live video style from active clip (when compareOn is active, shows ungraded original!)
  const activeFx = activeItem?.clip.fx ?? DEFAULT_FX;
  const videoStyle: CSSProperties = {
    filter: compareOn
      ? "none"
      : `brightness(${activeFx.brightness}%) contrast(${activeFx.contrast}%) saturate(${activeFx.saturate}%) sepia(${activeFx.warmth}%) blur(${activeFx.blur}px)`,
    transform: `translate(${activeFx.panX}px, ${activeFx.panY}px) scale(${activeFx.zoom / 100}) rotate(${activeFx.rotate}deg) scaleX(${activeFx.flipX ? -1 : 1})`,
    cursor: activeFx.zoom > 100 ? (panning ? "grabbing" : "grab") : "pointer",
  };
  const vignetteStyle: CSSProperties = {
    background: `radial-gradient(circle, transparent 48%, rgba(0,0,0,${activeFx.vignette / 100}) 100%)`,
  };

  // Ruler ticks
  const ticks = useMemo(() => {
    const total = Math.max(1, layout.total);
    const step = total > 180 ? 30 : total > 60 ? 10 : total > 20 ? 5 : 2;
    const arr: number[] = [];
    for (let t = 0; t <= total; t += step) arr.push(t);
    return arr;
  }, [layout.total]);

  const activeName = file?.name ?? "No video loaded";

  return (
    <div className="studio-root">
      {/* Top Header */}
      <header className="studio-topbar">
        <div className="studio-brand">
          <Link href="/">Cutmark</Link>
          <span className="studio-filename">{activeName}</span>
        </div>

        <div className="studio-clock">
          {fmt(playhead)} <span>/ {fmt(layout.total)}</span>
        </div>

        <div className="studio-topbar-actions">
          <button type="button" className="s-btn" onClick={() => inputRef.current?.click()}>
            {file ? "Replace" : "Import"}
          </button>
          {downloadUrl ? (
            <a className="s-btn primary" href={downloadUrl} download={`cutmark-${file?.name ?? "export.mp4"}`}>
              Download MP4
            </a>
          ) : (
            <button
              type="button"
              className="s-btn primary"
              disabled={!file || exporting || !clips.length}
              onClick={() => void exportVideo()}
            >
              {exporting ? "Exporting…" : "Export"}
            </button>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="video/*,.mp4,.mov,.webm,.mkv"
            style={{ display: "none" }}
            onChange={(e) => {
              void loadFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
      </header>

      {/* Left Icon Rail + Inspector + Monitor */}
      <main className="studio-middle">
        <nav className="studio-rail" aria-label="Editor tools">
          <button type="button" className={`rail-btn${sideTab === "clips" ? " active" : ""}`} title="Clips" aria-label="Clips" onClick={() => setSideTab("clips")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="14" height="12" rx="2"/><path d="M8 20h10a2 2 0 0 0 2-2V8"/></svg>
          </button>
          <button type="button" className={`rail-btn${sideTab === "effects" ? " active" : ""}`} title="Effects & Color" aria-label="Effects & Color" onClick={() => setSideTab("effects")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
          <button type="button" className={`rail-btn${sideTab === "transform" ? " active" : ""}`} title="Zoom & Framing" aria-label="Zoom & Framing" onClick={() => setSideTab("transform")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>
          </button>
          <button type="button" className={`rail-btn${sideTab === "settings" ? " active" : ""}`} title="Speed & Audio" aria-label="Speed & Audio" onClick={() => setSideTab("settings")}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </button>
        </nav>

        {/* Left Inspector */}
        <aside className="studio-inspector">
          {sideTab === "clips" && (
            <div className="insp-section">
              <div className="insp-head">
                <span className="insp-label">Clips</span>
                {clips.length > 0 && <span className="insp-clip-time">{clips.length}</span>}
              </div>
              {!layout.items.length ? (
                <p className="insp-empty">Import a video to see your clips here. Press C to split into separate clips.</p>
              ) : (
                <div className="insp-clip-list">
                  {layout.items.map(({ clip, start, length }) => {
                    const barPct = layout.total ? Math.max(18, Math.round((length / layout.total) * 100)) : 100;
                    const isSel = selectedClip?.id === clip.id;
                    return (
                      <button
                        key={clip.id}
                        type="button"
                        className={`insp-clip-row${isSel ? " selected" : ""}`}
                        onClick={() => { setSelectedId(clip.id); seekTimeline(start); }}
                      >
                        <span className="insp-clip-bar" aria-hidden="true" />
                        <span className="insp-clip-info">
                          <span style={{ fontSize: 12, color: "#ededec" }}>{clip.label}</span>
                          <span className="insp-clip-fill" style={{ width: `${barPct}%` }} />
                        </span>
                        <span className="insp-clip-time">{fmt(length)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {sideTab === "effects" && (
            !selectedClip ? (
              <p className="insp-empty">Load a video to adjust looks, color, and effects.</p>
            ) : (
              <>
                <div className="insp-section">
                  <div className="insp-head">
                    <span className="insp-label">Looks · {selectedClip.label}</span>
                    <div style={{ display: "flex", gap: 10 }}>
                      <button type="button" className="insp-reset" onClick={() => setCompareOn((v) => !v)}>
                        {compareOn ? "Show graded" : "Before / After"}
                      </button>
                      <button type="button" className="insp-reset" onClick={() => updateFx(DEFAULT_FX)}>Reset</button>
                    </div>
                  </div>
                  <div className="insp-presets">
                    {PRESETS.map((p) => (
                      <button key={p.name} type="button" className="s-btn" onClick={() => updateFx(p.fx)}>{p.name}</button>
                    ))}
                  </div>
                  {clips.length > 1 && (
                    <button type="button" className="s-btn" onClick={applyFxToAll}>Apply look to all clips</button>
                  )}
                </div>

                <div className="insp-section">
                  <span className="insp-label">Color &amp; Effects</span>
                  <label className="insp-slider">
                    <span>Brightness <b>{selectedClip.fx.brightness}%</b></span>
                    <input type="range" min={50} max={150} value={selectedClip.fx.brightness} onChange={(e) => updateFx({ brightness: +e.target.value })} />
                  </label>
                  <label className="insp-slider">
                    <span>Contrast <b>{selectedClip.fx.contrast}%</b></span>
                    <input type="range" min={50} max={150} value={selectedClip.fx.contrast} onChange={(e) => updateFx({ contrast: +e.target.value })} />
                  </label>
                  <label className="insp-slider">
                    <span>Saturation <b>{selectedClip.fx.saturate}%</b></span>
                    <input type="range" min={0} max={200} value={selectedClip.fx.saturate} onChange={(e) => updateFx({ saturate: +e.target.value })} />
                  </label>
                  <label className="insp-slider">
                    <span>Warmth <b>{selectedClip.fx.warmth}%</b></span>
                    <input type="range" min={0} max={60} value={selectedClip.fx.warmth} onChange={(e) => updateFx({ warmth: +e.target.value })} />
                  </label>
                  <label className="insp-slider">
                    <span>Blur <b>{selectedClip.fx.blur}px</b></span>
                    <input type="range" min={0} max={10} step={0.5} value={selectedClip.fx.blur} onChange={(e) => updateFx({ blur: +e.target.value })} />
                  </label>
                  <label className="insp-slider">
                    <span>Vignette <b>{selectedClip.fx.vignette}%</b></span>
                    <input type="range" min={0} max={85} value={selectedClip.fx.vignette} onChange={(e) => updateFx({ vignette: +e.target.value })} />
                  </label>
                </div>
              </>
            )
          )}

          {sideTab === "transform" && (
            !selectedClip ? (
              <p className="insp-empty">Load a video to zoom, pan, rotate, or flip.</p>
            ) : (
              <div className="insp-section">
                <span className="insp-label">Transform · {selectedClip.label}</span>
                <label className="insp-slider">
                  <span>Zoom <b>{selectedClip.fx.zoom}%</b></span>
                  <input type="range" min={100} max={250} value={selectedClip.fx.zoom} onChange={(e) => {
                    const nextZoom = +e.target.value;
                    updateFx(nextZoom <= 100 ? { zoom: 100, panX: 0, panY: 0 } : { zoom: nextZoom });
                  }} />
                </label>
                {selectedClip.fx.zoom > 100 && (
                  <div className="insp-row">
                    <button type="button" className="s-btn" onClick={() => updateFx({ panX: 0, panY: 0 })}>Center pan</button>
                    <span className="tl-hint">Drag video to pan</span>
                  </div>
                )}
                <div className="insp-row">
                  <button type="button" className="s-btn" onClick={() => updateFx({ rotate: (selectedClip.fx.rotate + 90) % 360 })}>
                    Rotate {selectedClip.fx.rotate}°
                  </button>
                  <button type="button" className={`s-btn${selectedClip.fx.flipX ? " active" : ""}`} onClick={() => updateFx({ flipX: !selectedClip.fx.flipX })}>
                    Flip
                  </button>
                </div>
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                  <span className="insp-label">Framing guide</span>
                  <div className="insp-row">
                    {([["none", "Off"], ["thirds", "Thirds"], ["vertical", "9:16 Reels"]] as const).map(([id, label]) => (
                      <button key={id} type="button" className={`s-btn${guide === id ? " active" : ""}`} onClick={() => setGuide(id)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )
          )}

          {sideTab === "settings" && (
            !selectedClip ? (
              <p className="insp-empty">Load a video to adjust playback speed and audio.</p>
            ) : (
              <div className="insp-section">
                <div className="insp-head">
                  <span className="insp-label">Speed &amp; Audio</span>
                  <button type="button" className={`s-btn${selectedClip.muted ? " active" : ""}`} onClick={() => updateClip({ muted: !selectedClip.muted })}>
                    {selectedClip.muted ? "Muted" : "Audio on"}
                  </button>
                </div>
                <div className="insp-row">
                  {SPEEDS.map((sp) => (
                    <button key={sp} type="button" className={`s-btn${selectedClip.speed === sp ? " active" : ""}`} onClick={() => updateClip({ speed: sp })}>
                      {sp}×
                    </button>
                  ))}
                </div>
                <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 5 }}>
                  <span className="insp-label">Audio Level</span>
                  <div className="vu-meter" aria-label="Live audio level">
                    <div className="vu-fill" style={{ width: `${playing && !selectedClip.muted ? vuLevel : 0}%` }} />
                  </div>
                </div>
              </div>
            )
          )}
        </aside>

        <section
          className={`studio-monitor${dragging ? " dragging" : ""}`}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void loadFile(e.dataTransfer.files[0]);
          }}
        >
          {!url ? (
            <div className="monitor-empty">
              <h1>Drop a video to start editing</h1>
              <p>Split into clips, cut out what you don&apos;t want, tweak color &amp; speed, and export — all in your browser.</p>
              <button type="button" className="s-btn primary" onClick={() => inputRef.current?.click()}>
                Choose video
              </button>
            </div>
          ) : (
            <div className="monitor-frame">
              <video
                ref={videoRef}
                src={url}
                playsInline
                draggable={false}
                className="monitor-video"
                style={videoStyle}
                onPointerDown={(e) => {
                  if (activeFx.zoom <= 100 || !selectedClip) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  panDragRef.current = { x: e.clientX, y: e.clientY, startX: selectedClip.fx.panX, startY: selectedClip.fx.panY };
                  setPanning(true);
                }}
                onPointerMove={(e) => {
                  const d = panDragRef.current;
                  if (!d) return;
                  updateFx({ panX: Math.round(d.startX + (e.clientX - d.x)), panY: Math.round(d.startY + (e.clientY - d.y)) });
                }}
                onPointerUp={(e) => {
                  if (!panDragRef.current) return;
                  panDragRef.current = null;
                  setPanning(false);
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onDoubleClick={() => {
                  if (activeFx.panX !== 0 || activeFx.panY !== 0) updateFx({ panX: 0, panY: 0 });
                }}
                onClick={() => {
                  if (activeFx.zoom <= 100) togglePlay();
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onTimeUpdate={handleTimeUpdate}
              />
              {activeFx.vignette > 0 && !compareOn && <div className="monitor-vignette" style={vignetteStyle} />}
              {guide === "thirds" && <div className="monitor-guide-thirds" aria-hidden="true" />}
              {guide === "vertical" && <div className="monitor-guide-vertical" aria-hidden="true" />}
            </div>
          )}

          {(error || status) && (
            <div className={`monitor-toast${error ? " error" : ""}`}>{error || status}</div>
          )}
        </section>
      </main>

      {/* Bottom Timeline */}
      <footer className="studio-timeline">
        <div className="tl-toolbar">
          <div className="tl-group">
            <button type="button" className="s-btn" disabled={!clips.length} onClick={() => seekTimeline(0)}>
              Start
            </button>
            <button type="button" className="s-btn primary" disabled={!clips.length} onClick={togglePlay}>
              {playing ? "Pause" : "Play"}
            </button>
            <button type="button" className="s-btn" disabled={!clips.length} onClick={splitClip}>
              Split
            </button>
            <button type="button" className="s-btn danger" disabled={clips.length <= 1 || !selectedClip} onClick={deleteClip}>
              Delete clip
            </button>
            <button type="button" className="s-btn" disabled={clips.length <= 1 || !selectedClip} onClick={() => moveClip(-1)} title="Move clip left">
              ←
            </button>
            <button type="button" className="s-btn" disabled={clips.length <= 1 || !selectedClip} onClick={() => moveClip(1)} title="Move clip right">
              →
            </button>
            <button type="button" className="s-btn" disabled={!url} onClick={grabFrame} title="Save current frame as PNG">
              Grab frame
            </button>
            <button type="button" className="s-btn" disabled={!past.length} onClick={undo}>
              Undo
            </button>
            <button type="button" className="s-btn" disabled={!future.length} onClick={redo}>
              Redo
            </button>
          </div>

          <span className="tl-hint">Space play · C split · Del remove · Drag ruler to scrub</span>

          <div className="tl-group">
            <button type="button" className="s-btn" onClick={() => setZoomScale((z) => Math.max(1, +(z - 0.5).toFixed(1)))}>
              −
            </button>
            <span className="tl-hint">{zoomScale}×</span>
            <button type="button" className="s-btn" onClick={() => setZoomScale((z) => Math.min(4, +(z + 0.5).toFixed(1)))}>
              +
            </button>
          </div>
        </div>

        <div className="tl-scroll">
          <div ref={trackAreaRef} className="tl-track-area" style={{ width: `${zoomScale * 100}%` }}>
            {/* Ruler — smooth pointer-capture drag scrubbing */}
            <div
              className="tl-ruler"
              onPointerDown={(e) => {
                if (!layout.total) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                scrubbingRef.current = true;
                videoRef.current?.pause();
                scrubToClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!scrubbingRef.current) return;
                scrubToClientX(e.clientX);
              }}
              onPointerUp={(e) => {
                if (!scrubbingRef.current) return;
                scrubbingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              }}
              onPointerCancel={() => {
                scrubbingRef.current = false;
              }}
            >
              {ticks.map((t) => (
                <span
                  key={t}
                  className="tl-tick"
                  style={{ left: `${layout.total ? (t / layout.total) * 100 : 0}%` }}
                >
                  {fmt(t)}
                </span>
              ))}
            </div>

            {/* Clips Lane */}
            <div className="tl-lane">
              {!layout.items.length ? (
                <div className="tl-empty-lane">Your clips will appear here after you import a video</div>
              ) : (
                layout.items.map(({ clip, start, length }) => {
                  const pct = layout.total ? (length / layout.total) * 100 : 100;
                  const isSelected = selectedClip?.id === clip.id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      className={`tl-clip${isSelected ? " selected" : ""}`}
                      style={{ flexBasis: `${pct}%`, flexGrow: 0, flexShrink: 0 }}
                      onClick={() => {
                        setSelectedId(clip.id);
                        seekTimeline(start);
                      }}
                    >
                      <span className="tl-clip-name">{clip.label}</span>
                      <span className="tl-clip-meta">
                        {length.toFixed(1)}s{clip.speed !== 1 ? ` · ${clip.speed}×` : ""}{clip.muted ? " · muted" : ""}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Playhead */}
            {layout.total > 0 && (
              <div
                ref={playheadRef}
                className="tl-playhead"
                style={{ left: `${Math.max(0, Math.min(100, (playhead / layout.total) * 100))}%` }}
              />
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
