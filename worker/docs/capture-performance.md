# Capture performance — September 11, 2026

Implemented and tested locally. **Not deployed.** Recovery checkpoint before
these changes: `3eb8a0c` (`Checkpoint app reliability and billing analytics before
performance work`). No mobile, website, billing, or response-schema changes in
this performance batch.

## Implemented behavior

- RTMPose reuses one detector/pose model pair per worker process. Every video
  gets fresh identity, bounding-box, smoothing, detector-stride, and missed-frame
  state. A shared inference lock protects RTMLib's mutable preprocessing buffers,
  including calls from development endpoints outside the capture queue.
- Aggregate stage timings distinguish model loading/acquisition, inference wait,
  detection, pose, decoding, drawing, filmstrip encoding, overlay writes/finalizing,
  normalization, clean-clip creation, and result serialization/persistence.
  Timing logs contain only stage names, elapsed seconds, and call counts.
- Optional queued-job preprocessing exports the selected interval with up to
  half a second of padding on each side. It applies the existing scaling rules
  and manual rotation in the same FFmpeg encode. Admitted source bytes, job ID,
  and fingerprint parameters remain unchanged. Response window, series, and
  filmstrip timestamps are restored to the original video clock; events retain
  their original times, including flight calculation.

| Setting | Default | Purpose |
| --- | --- | --- |
| `RIDERLENS_REUSE_POSE_MODELS` | `1` | Set to `0` to restore per-video model loading. |
| `RIDERLENS_WINDOW_NORMALIZATION` | `0` | Set to `1` only for controlled validation of selected-interval normalization. |

The selected-interval candidate requires matching positive average/nominal FPS,
an explicit zero source start timestamp, and a finite duration. It checks the
export's duration, FPS, and start timestamp. Failed or undecodable exports are
discarded and use full-source normalization. Metadata alone cannot establish
that every timestamp is CFR: **this optimization remains disabled by default**
pending broader real phone-video and playback validation. It does not accelerate
the upload, and it currently applies only to `/capture/jobs`.

Model reuse also benefits legacy `/capture/record` clients after a worker
deployment, without a store update. Existing completed results remain cached;
none are reprocessed by this change. Queue capacity and simultaneous analysis
count are unchanged.

## Measurements

Local macOS 26.6.2 ARM64, 12 logical CPUs, RTMPose balanced/ONNX CPU, one-second
selection (4.4–5.4) from the repository's approximately nine-second 1280×720
fixture. Each configuration ran in a fresh process, with three sequential jobs
and a unique ID per job. The table shows the median of jobs 2 and 3. This small,
fixed-order sample is diagnostic, not a statistical or production benchmark.
OS disk caches were not cleared. Upload, queue waiting, HTTP compression, network
transfer, and client decoding are excluded.

| Input | Per-video loading, full normalization | Model reuse, full normalization | Model reuse, selected normalization |
| --- | ---: | ---: | ---: |
| Original fixture, irregular rate | 3.328 s | 3.235 s | 3.438 s; safely fell back to full normalization |
| Fixture converted to CFR 30 FPS | 3.367 s | 3.277 s | 2.599 s |

Observations:

- Cache-only improvement was about 2.8% locally. Model load took approximately
  0.04 s on subsequent uncached runs; detection plus pose took approximately
  1.8–1.9 s. Model loading was not the dominant local cost.
- CFR selected export reduced encode time from approximately 1.07 s to 0.33 s,
  plus approximately 0.10 s of probing. Total processing was about 23% lower
  than the uncached baseline on this particular short selection. A selection
  covering nearly the entire source saves much less work.
- All runs returned 30 measurements and 30 filmstrip images. For each input,
  baseline and cache-only series/filmstrip SHA-256 hashes matched exactly on
  every run, including warm jobs. Selected export changes encoding boundaries
  and produced different image and pose hashes; equivalent accuracy on varied
  real footage has **not** been established.
- Original-input process peak RSS was 1193.5 MiB uncached and 1045.0 MiB cached
  in these runs. This is the process high-water mark, not steady-state memory
  or combined process/FFmpeg peak. Loaded models now remain resident between
  jobs. Production CPU and memory effects still require measurement.

Raw stage measurements: [original fixture](benchmarks/2026-09-11-capture-original.json)
and [CFR derivative](benchmarks/2026-09-11-capture-cfr.json).

Stage durations are **inclusive, not additive**: for example, `model_load` is
inside `model_acquire`, and preprocessing is inside the job total. Detector and
pose stages include wrapper preprocessing/postprocessing, not just ONNX kernel
execution. `overlay_write` includes pipe backpressure; encoding overlaps other
work. The queued profile starts after admission; the legacy direct-upload profile
includes normalization after multipart receipt. Legacy `upload_id` requests have
already normalized the upload in a separate request. Do not compare those totals
as identical end-to-end measurements.

## Validation and reproduction

From `worker/`, with installed dependencies and cached RTMPose weights:

```sh
env SENTRY_DSN= ANTHROPIC_API_KEY= .venv/bin/python -m pytest tests/ -q
.venv/bin/python scripts/benchmark_capture.py --output ../tmp/capture-benchmark.json
```

Result: **185 tests passed**, with two existing protobuf deprecation warnings.
Four MediaPipe tests could not create the macOS OpenGL context inside the
sandbox; rerunning the full suite outside the sandbox passed all tests.

Added tests cover concurrent single initialization, A→B→A tracking isolation,
inference serialization and exception recovery, cache disable/configuration
changes, independent timing contexts, preprocessing failure recovery, original
job/source preservation, and public timestamp/flight alignment. Real FFmpeg
fixtures exercise frame identity at 24, 30, 30000/1001, 60000/1001, and 120 FPS,
non-frame-aligned selection, EOF, audio retention, and display/manual rotation.
Model inference is mocked in deterministic preprocessing tests; the separate
benchmarks above exercise the real RTMPose models.

To reproduce the CFR derivative, from the repository root:

```sh
ffmpeg -y -loglevel error -i clips/regular_jump/fail/jump_fail.mp4 -r 30 -c:v libx264 -crf 18 -c:a aac tmp/benchmark-cfr.mp4
```

Then from `worker/`:

```sh
.venv/bin/python scripts/benchmark_capture.py --clip ../tmp/benchmark-cfr.mp4 --output ../tmp/capture-benchmark-cfr.json
```

The benchmark disables Sentry and the external AI key before loading app settings,
uses temporary capture/result storage, and makes no production requests. Always
compare configurations in separate processes: disabling reuse at runtime bypasses
the cache but does not unload a pair already retained by that process.

## Release and follow-up

For a future worker rollout, initially retain selected normalization disabled.
Verify cold and warm real jobs, legacy results, queue recovery, RSS/CPU between
jobs, and p50/p95 stage timings under representative Fly load. A rollback of model
reuse sets its flag to `0` and restarts the worker so retained sessions are freed;
the source checkpoint also remains available. Preserve the persistent queue volume.

Before enabling selected normalization, expand quality and playback comparisons
to actual iOS/Android CFR/VFR/HEVC/HDR, long/4K/portrait videos, audio alignment,
and keyframe behavior of the existing stream-copy clean clip. Synthetic timing
tests and the CFR derivative do not replace this gate.

CPU thread tuning is deferred until the new timings are measured on the Fly
machine. No global ONNX monkeypatch, lower pose resolution, frame thinning,
additional machine, mobile trimming, or new media-download contract was added.
