# Original workflow

The active page mounts `SimpleEditor`: import, source preview, one trim, detect cuts, optional English captions, MP4 and SRT downloads, and recent projects below import. Thin neutral trim handles retain the previous visual correction.

The current storage schema and processing engines remain in use. Source media, corrected source-time captions, prior successful output and unfinished drafts stay separate. Cancelling or failing optional analysis or export does not replace the previous successful output. Saving failures keep the working tab and its downloads available; Retry save retries storage.

Earlier projects using multiple ranges, assemblies, named clips, images/titles, burned captions, changed framing/audio or nondefault export formats open with editing disabled. They can download a full backup including referenced media, or start a new single-source edit with a fresh project ID. The stored original project is unchanged. Simple older projects remain editable, including the original export-only history format.

The previous `Editor` and advanced components are retained as compatibility/history code, not mounted behind another menu. Earlier browser suites targeting those controls describe the historical editor; `frontend/tests/original-workflow.mjs` verifies the active workflow. Unit tests continue checking the shared timing, export, storage and backup contracts.

## Verification

Run `npm test`, `npm run lint`, and `npm run build` in `frontend`. The 55 unit checks cover shared contracts and simple-project compatibility. Browser scripts require Playwright/Edge and fixture/environment paths as in the earlier verification scripts:

- `original-workflow.mjs`: real cut detection; strict time entry; frame keyboard and pointer trim undo; native and automatic FFmpeg MP4 exports with decoded boundary colors/audio/duration checked; source-relative corrected captions and SRT; reopening; invalid output, cancellation and quota retry; protected older projects and source-inclusive backup; mobile/tablet/desktop and 200% zoom.
- `original-speech.mjs`: actual English model download/recognition; corrected wording across trimmed re-exports; cached regeneration without model network and undo; unchanged fractional time-field regression.
- `original-history.mjs`: original IndexedDB version-one migration, source/export-only timebases, corrections across reopen and missing-media recovery.

Verification uses local Edge and small media fixtures. Broad codec/device support is browser-dependent; the earlier advanced-interface browser suites are not current-interface acceptance tests.

### Timeline interaction

Trim dragging uses one geometry snapshot and one visual update per animation frame, then commits one undo step on release. Exact time fields follow the draft. Pointer cancellation, lost capture, Escape, window blur and resizing restore the prior range. Cut snapping holds its target until the pointer moves beyond a wider release radius; Shift bypasses snapping. Overlapping handle hit areas resolve to the nearest visible edge for short selections.

Dragging inside the timeline scrubs the source continuously without editing the trim. Scrubbing pauses playback and resumes it on release if it was already playing; cancelling restores the old playhead position. The playhead follows playing video at screen refresh rate without rerendering the caption list. `frontend/tests/timeline-drag.mjs` checks mouse/touch input, continuous scrubbing, rapid release, live fields, one-step undo, cancellation, snap hysteresis, short selections, 200% zoom and playback tracking.
