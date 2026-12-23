# Technical view on public shares

The released mobile app continues using `POST /share` and sharing its existing
video. The public page now offers **Motion lab**; `?view=technical` opens it
directly. No mobile binary, app credential, database migration, or new AI API is
required.

## Flow

- Opening the lab reads `GET /s/{share_id}/technical`; reads never launch inference.
- **Generate analysis** calls `POST /s/{share_id}/technical`. A bounded in-memory
  queue deduplicates a share and runs at most two queued/processing jobs. Inference
  uses the capture worker's exclusive CPU lock and yields to mobile requests
  already waiting. Busy responses are retryable.
- The worker re-analyzes the stored clip with the existing pose engine. Enriched
  shares use `clean.mp4`. Legacy shares can contain a burned-in skeleton; that
  provenance is displayed and exported. No original footage is silently inferred.
- Results are written once to `shares/{id}/motion-v1.json`. The normal share
  manifest and mobile response remain unchanged. Results survive worker restarts.
  Interrupted jobs without a result can be explicitly started again after restart.
- The UI polls for progress, then animates the skeleton without video, overlays
  it on video, or shows only measurements. Frame stepping follows analyzed sample
  timestamps. All joints can be exported as CSV or JSON with method metadata.

The current queue is designed for the existing **single worker machine**. Before
scaling to multiple machines, move job ownership/deduplication into shared durable
storage. Anonymous generation is rate-limited and accepts only existing share
capabilities; browser requests from unrelated origins are rejected. No shared
mobile API key is embedded in the page.

## Measurement contract

- Oriented-image pixel coordinates, bottom-left origin, X right and Y up.
- Actual decoded presentation timestamps, with explicitly labelled frame-rate
  fallback when decoder timestamps are unavailable. At most 60 samples/second,
  480 samples/clip, 30 seconds/clip. Sampling selects real frames rather than
  duplicating frames onto an artificial clock.
- Bilateral shoulders, elbows, wrists, hips, knees, ankles, heels, toes and nose.
- Confidence below 0.5, nonfinite/out-of-image points, missed detections and
  temporally held landmarks produce null positions; confidence/status remain.
- Raw positions are exported. A centered seven-sample degree-2 least-squares fit
  produces smoothed positions and the first/second derivatives at each center.
  Fits never cross gaps or held points, and omit the first/last three samples of
  each uninterrupted segment. Time differences, not frame indices, drive the fit.
- Speed and acceleration are magnitudes in px/s and px/s², explicitly experimental.
  Joint angles use pixel geometry and degrees. Y is image position, **not jump
  height or ground clearance**. No real-world scale, 3D reconstruction or camera
  compensation is claimed. Hip centering affects display only, not data.

## Validation

`cd worker && .venv/bin/pytest tests -q`

Focused tests: `test_motion.py`, `test_motion_api.py`, `test_share.py`, and
`test_pose_engine.py`. Numerical tests recover known quadratic trajectories on
irregular timestamps and check missing/held observations, derivative boundaries,
frame timing, angles, cache reuse, restart behavior, origin checks and rate limits.

Browser QA covers skeleton playback, frame stepping, graph-only/video modes,
joint selection, experimental acceleration graphs, CSV export, normal-player
restoration, responsive layout and JavaScript errors. A real RTMPose analysis of
the repository's `moment-jump_fail.mp4` produced 89 frames with presentation
timestamps; missing tracking remains visible as gaps.

## Release scope

The initial deployment uses the existing production image as its base and copies
only the new motion modules, the public-page assets, and narrowly patched
`main.py`/`pose_engine.py`. Pre-existing uncommitted capture-performance work is
excluded. No changes to mobile code or dependencies are needed.

Rollback: redeploy the previous image recorded in the release manifest. The new
`motion-v1.json` objects are additive and harmless to the previous worker.

## Public metadata boundary

Public motion data uses an explicit top-level field allowlist. Engine names and
internal diagnostic fields are excluded both when writing a result and when
reading older results. Measurements, confidence, timing, coordinate conventions
and the derivative method remain public so exports can be interpreted correctly.

`scripts/sanitize_share_motion.py` reports existing public objects needing cleanup;
`--apply` overwrites only those motion JSON objects with the sanitized data and
verifies the saved result. It paginates share folders and never prints credentials
or video data. New/rewritten objects use a 60-second cache lifetime rather than a
year. Previously downloaded copies cannot be recalled.

The worker does not serve `/openapi.json`, `/docs`, or `/redoc`. Its API routes
remain available. `/health` returns only `ok` and `captureJobsEnabled`: released
mobile clients require the latter to choose the background upload workflow.
Detailed diagnostics remain callable privately as `app.main.worker_diagnostics()`
through the operator console. Public-facing coaching/error text uses generic
body-detection terminology instead of library names. Storage URLs and hosting
headers are unchanged; this is not an attempt to make web infrastructure invisible.
