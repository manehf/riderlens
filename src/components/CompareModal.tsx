import * as ScreenOrientation from "expo-screen-orientation";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Film,
  Link2,
  Pause,
  PersonStanding,
  Play,
  RotateCcw,
  X
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Image,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { getRecordTitle } from "../services/analysis";
import {
  clampDelta,
  clearSavedCompareAnchors,
  computeFrameStepSeconds,
  computeSyncedPairState,
  computeSyncRange,
  formatSignedSeconds,
  loadSavedCompareAnchors,
  pickDefaultSyncAnchor,
  saveCompareAnchors
} from "../services/comparisonSync";
import { loadRecordDetail } from "../services/recordStore";
import { radius, spacing, tokens } from "../theme/tokens";
import type { FilmstripFrame, JumpRecord } from "../types/domain";
import { AppText, NumberText } from "./ui";

type CompareModalProps = {
  visible: boolean;
  recordA?: JumpRecord;
  recordB?: JumpRecord;
  onSwap: () => void;
  onClose: () => void;
};

type ViewerMode = "skeleton" | "video";
type ControlTarget = "both" | "a" | "b";

const PLAYBACK_SPEEDS = [1, 0.5, 0.25];
const FRAME_WINDOW = 3;
const FRAME_HOLD_DELAY_MS = 380;
const FRAME_HOLD_REPEAT_MS = 100;

function speedLabel(speed: number): string {
  return speed === 1 ? "1×" : speed === 0.5 ? "½×" : "¼×";
}

function CompareFrameWindow({ frames, index }: { frames: FilmstripFrame[]; index: number }) {
  const mounted = useMemo(() => {
    if (frames.length === 0) return [];
    const indices = new Set<number>();
    for (let delta = -FRAME_WINDOW; delta <= FRAME_WINDOW; delta++) {
      const next = index + delta;
      if (next >= 0 && next < frames.length) indices.add(next);
    }
    return [...indices].sort((a, b) => a - b);
  }, [frames.length, index]);

  return (
    <View style={StyleSheet.absoluteFill}>
      {mounted.map((frameIndex) => (
        <Image
          key={frames[frameIndex].t}
          source={{ uri: frames[frameIndex].image }}
          style={[StyleSheet.absoluteFill, frameIndex !== index && styles.frameHidden]}
          resizeMode="contain"
          fadeDuration={0}
        />
      ))}
    </View>
  );
}

export function CompareModal({ visible, recordA, recordB, onSwap, onClose }: CompareModalProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isLandscape = width > height;

  const [mode, setMode] = useState<ViewerMode>("skeleton");
  const [controlTarget, setControlTarget] = useState<ControlTarget>("both");
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);

  const [framesA, setFramesA] = useState<FilmstripFrame[]>([]);
  const [framesB, setFramesB] = useState<FilmstripFrame[]>([]);
  const [anchorA, setAnchorA] = useState(0);
  const [anchorB, setAnchorB] = useState(0);
  const [defaultAnchorA, setDefaultAnchorA] = useState(0);
  const [defaultAnchorB, setDefaultAnchorB] = useState(0);
  const [deltaSeconds, setDeltaSeconds] = useState(0);

  const deltaRef = useRef(0);
  deltaRef.current = deltaSeconds;
  const anchorARef = useRef(0);
  anchorARef.current = anchorA;
  const anchorBRef = useRef(0);
  anchorBRef.current = anchorB;
  const controlTargetRef = useRef<ControlTarget>("both");
  controlTargetRef.current = controlTarget;
  const playingRef = useRef(false);
  playingRef.current = playing;

  // Unlock orientation while comparing so riders can rotate to landscape for
  // true left-by-right comparison, and lock back to portrait before closing.
  useEffect(() => {
    if (!visible) return;
    void ScreenOrientation.unlockAsync().catch(() => undefined);
    return () => {
      void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    };
  }, [visible]);

  const handleClose = useCallback(() => {
    setPlaying(false);
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP)
      .catch(() => undefined)
      .finally(onClose);
  }, [onClose]);

  // Load both filmstrips when the selected pair opens or swaps.
  useEffect(() => {
    if (!visible || !recordA || !recordB) {
      setPlaying(false);
      return;
    }
    let active = true;
    setPlaying(false);
    setLoading(true);
    void Promise.all([
      recordA.detailUri ? loadRecordDetail(recordA.id, recordA.detailUri).catch(() => undefined) : Promise.resolve(undefined),
      recordB.detailUri ? loadRecordDetail(recordB.id, recordB.detailUri).catch(() => undefined) : Promise.resolve(undefined),
      loadSavedCompareAnchors(recordA.id, recordB.id)
    ]).then(([detailA, detailB, savedAnchors]) => {
      if (!active) return;
      const nextFramesA = detailA?.filmstrip ?? [];
      const nextFramesB = detailB?.filmstrip ?? [];
      const defaultA = pickDefaultSyncAnchor(recordA, nextFramesA);
      const defaultB = pickDefaultSyncAnchor(recordB, nextFramesB);
      const minA = nextFramesA[0]?.t ?? recordA.windowStart;
      const maxA = nextFramesA[nextFramesA.length - 1]?.t ?? recordA.windowEnd;
      const minB = nextFramesB[0]?.t ?? recordB.windowStart;
      const maxB = nextFramesB[nextFramesB.length - 1]?.t ?? recordB.windowEnd;
      const restoredA =
        savedAnchors?.anchorA !== undefined
          ? Math.max(minA, Math.min(maxA, savedAnchors.anchorA))
          : defaultA;
      const restoredB =
        savedAnchors?.anchorB !== undefined
          ? Math.max(minB, Math.min(maxB, savedAnchors.anchorB))
          : defaultB;
      setFramesA(nextFramesA);
      setFramesB(nextFramesB);
      setAnchorA(restoredA);
      setAnchorB(restoredB);
      anchorARef.current = restoredA;
      anchorBRef.current = restoredB;
      setDefaultAnchorA(defaultA);
      setDefaultAnchorB(defaultB);
      setControlTarget("both");
      controlTargetRef.current = "both";
      const hasSaved = savedAnchors?.anchorA !== undefined && savedAnchors?.anchorB !== undefined;
      // Start right on the saved aligned moment when reopening a tuned pair;
      // otherwise start from the beginning so Play runs approach → takeoff → landing.
      const range = computeSyncRange(
        nextFramesA,
        restoredA,
        nextFramesB,
        restoredB,
        recordA.windowStart,
        recordA.windowEnd,
        recordB.windowStart,
        recordB.windowEnd
      );
      const initialDelta = hasSaved ? 0 : range.minDelta;
      deltaRef.current = initialDelta;
      setDeltaSeconds(initialDelta);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [visible, recordA?.id, recordB?.id]);

  const range = useMemo(
    () =>
      computeSyncRange(
        framesA,
        anchorA,
        framesB,
        anchorB,
        recordA?.windowStart ?? 0,
        recordA?.windowEnd ?? 1,
        recordB?.windowStart ?? 0,
        recordB?.windowEnd ?? 1
      ),
    [anchorA, anchorB, framesA, framesB, recordA?.windowEnd, recordA?.windowStart, recordB?.windowEnd, recordB?.windowStart]
  );

  const startA = framesA[0]?.t ?? recordA?.windowStart ?? 0;
  const endA = Math.max(startA + 0.05, framesA[framesA.length - 1]?.t ?? recordA?.windowEnd ?? 1);
  const startB = framesB[0]?.t ?? recordB?.windowStart ?? 0;
  const endB = Math.max(startB + 0.05, framesB[framesB.length - 1]?.t ?? recordB?.windowEnd ?? 1);

  const stepSecondsA = useMemo(() => computeFrameStepSeconds(framesA), [framesA]);
  const stepSecondsB = useMemo(() => computeFrameStepSeconds(framesB), [framesB]);
  const stepSeconds = useMemo(() => Math.min(stepSecondsA, stepSecondsB), [stepSecondsA, stepSecondsB]);

  const synced = useMemo(
    () =>
      computeSyncedPairState({
        framesA,
        anchorA,
        windowStartA: recordA?.windowStart ?? 0,
        windowEndA: recordA?.windowEnd ?? 1,
        framesB,
        anchorB,
        windowStartB: recordB?.windowStart ?? 0,
        windowEndB: recordB?.windowEnd ?? 1,
        deltaSeconds
      }),
    [anchorA, anchorB, deltaSeconds, framesA, framesB, recordA?.windowEnd, recordA?.windowStart, recordB?.windowEnd, recordB?.windowStart]
  );

  const uriA = mode === "skeleton" ? (recordA?.skeletonClipUri ?? recordA?.clipUri) : (recordA?.clipUri ?? recordA?.skeletonClipUri);
  const uriB = mode === "skeleton" ? (recordB?.skeletonClipUri ?? recordB?.clipUri) : (recordB?.clipUri ?? recordB?.skeletonClipUri);

  const playerA = useVideoPlayer(visible && uriA ? uriA : null, (instance) => {
    instance.loop = false;
    instance.muted = true;
    instance.pause();
  });
  const playerB = useVideoPlayer(visible && uriB ? uriB : null, (instance) => {
    instance.loop = false;
    instance.muted = true;
    instance.pause();
  });

  // Pause cleanly when app backgrounds or modal hides.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") setPlaying(false);
    });
    return () => sub.remove();
  }, []);

  // Seek video players whenever paused and delta/anchor/mode changes so Video
  // mode stays frame-accurate during stepping and scrubbing.
  useEffect(() => {
    if (!visible || playing) return;
    try {
      playerA.pause();
      playerA.currentTime = synced.a.clipTime;
    } catch {
      // Ignore transient player detach errors.
    }
    try {
      playerB.pause();
      playerB.currentTime = synced.b.clipTime;
    } catch {
      // Ignore transient player detach errors.
    }
  }, [playerA, playerB, playing, synced.a.clipTime, synced.b.clipTime, visible, mode]);

  // Synchronized playback loop:
  // - In Skeleton mode (when both filmstrips exist), stepping the master clock
  //   drives both FrameWindows on the exact same JS frame — zero native-decoder drift!
  // - In Video mode (or when a filmstrip is missing), both native VideoPlayers
  //   seek to their synced clipTime and run at `speed`, staying locked to the
  //   shared timeline clock and pausing/starting at each clip's boundaries.
  const useNativeDualPlayback = mode === "video" || framesA.length === 0 || framesB.length === 0;

  useEffect(() => {
    if (!visible || !playing) {
      try {
        playerA.pause();
      } catch {
        // ignore
      }
      try {
        playerB.pause();
      } catch {
        // ignore
      }
      return;
    }

    let lastTick = Date.now();
    let playingA = false;
    let playingB = false;

    const syncNativePlayers = (nextDelta: number, nextAnchorA: number, nextAnchorB: number, forceSeek: boolean) => {
      if (!useNativeDualPlayback) return;
      const target = controlTargetRef.current;
      const state = computeSyncedPairState({
        framesA,
        anchorA: nextAnchorA,
        windowStartA: recordA?.windowStart ?? 0,
        windowEndA: recordA?.windowEnd ?? 1,
        framesB,
        anchorB: nextAnchorB,
        windowStartB: recordB?.windowStart ?? 0,
        windowEndB: recordB?.windowEnd ?? 1,
        deltaSeconds: nextDelta
      });

      const activeA = target !== "b" && !state.a.beforeStart && !state.a.afterEnd;
      const activeB = target !== "a" && !state.b.beforeStart && !state.b.afterEnd;

      try {
        if (activeA) {
          if (forceSeek || !playingA) {
            playerA.currentTime = state.a.clipTime;
            playerA.playbackRate = speed;
            playerA.play();
            playingA = true;
          } else {
            playerA.playbackRate = speed;
          }
        } else if (playingA || forceSeek) {
          playerA.pause();
          playerA.currentTime = state.a.clipTime;
          playingA = false;
        }
      } catch {
        // ignore
      }

      try {
        if (activeB) {
          if (forceSeek || !playingB) {
            playerB.currentTime = state.b.clipTime;
            playerB.playbackRate = speed;
            playerB.play();
            playingB = true;
          } else {
            playerB.playbackRate = speed;
          }
        } else if (playingB || forceSeek) {
          playerB.pause();
          playerB.currentTime = state.b.clipTime;
          playingB = false;
        }
      } catch {
        // ignore
      }
    };

    syncNativePlayers(deltaRef.current, anchorARef.current, anchorBRef.current, true);

    const activeStep = controlTarget === "a" ? stepSecondsA : controlTarget === "b" ? stepSecondsB : stepSeconds;
    const intervalMs = useNativeDualPlayback ? 45 : Math.max(16, Math.round((activeStep * 1000) / speed));
    const timer = setInterval(() => {
      if (!playingRef.current) return;
      const now = Date.now();
      const dt = ((now - lastTick) / 1000) * speed;
      lastTick = now;

      const target = controlTargetRef.current;
      let looped = false;
      if (target === "a") {
        let nextTimeA = anchorARef.current + deltaRef.current + dt;
        if (nextTimeA >= endA) {
          nextTimeA = startA;
          looped = true;
        }
        const nextAnchorA = nextTimeA - deltaRef.current;
        anchorARef.current = nextAnchorA;
        setAnchorA(nextAnchorA);
        syncNativePlayers(deltaRef.current, nextAnchorA, anchorBRef.current, looped);
      } else if (target === "b") {
        let nextTimeB = anchorBRef.current + deltaRef.current + dt;
        if (nextTimeB >= endB) {
          nextTimeB = startB;
          looped = true;
        }
        const nextAnchorB = nextTimeB - deltaRef.current;
        anchorBRef.current = nextAnchorB;
        setAnchorB(nextAnchorB);
        syncNativePlayers(deltaRef.current, anchorARef.current, nextAnchorB, looped);
      } else {
        let next = deltaRef.current + dt;
        if (next >= range.maxDelta) {
          next = range.minDelta;
          looped = true;
        }
        deltaRef.current = next;
        setDeltaSeconds(next);
        syncNativePlayers(next, anchorARef.current, anchorBRef.current, looped);
      }
    }, intervalMs);

    return () => {
      clearInterval(timer);
      try {
        playerA.pause();
      } catch {
        // ignore
      }
      try {
        playerB.pause();
      } catch {
        // ignore
      }
    };
  }, [
    controlTarget,
    endA,
    endB,
    framesA,
    framesB,
    playerA,
    playerB,
    playing,
    range.maxDelta,
    range.minDelta,
    recordA?.windowEnd,
    recordA?.windowStart,
    recordB?.windowEnd,
    recordB?.windowStart,
    speed,
    startA,
    startB,
    stepSeconds,
    stepSecondsA,
    stepSecondsB,
    useNativeDualPlayback,
    visible
  ]);

  const persistCurrentAnchors = useCallback(
    (nextA: number, nextB: number) => {
      if (!recordA || !recordB) return;
      void saveCompareAnchors(recordA.id, nextA, recordB.id, nextB);
    },
    [recordA, recordB]
  );

  const selectControlTarget = useCallback(
    (next: ControlTarget) => {
      setPlaying(false);
      if (next === "both" && controlTargetRef.current !== "both") {
        // Lock and persist the currently aligned A & B frames as the new delta = 0 sync origin.
        const lockedA = synced.a.sourceTime;
        const lockedB = synced.b.sourceTime;
        anchorARef.current = lockedA;
        anchorBRef.current = lockedB;
        deltaRef.current = 0;
        setAnchorA(lockedA);
        setAnchorB(lockedB);
        setDeltaSeconds(0);
        persistCurrentAnchors(lockedA, lockedB);
      }
      controlTargetRef.current = next;
      setControlTarget(next);
    },
    [persistCurrentAnchors, synced.a.sourceTime, synced.b.sourceTime]
  );

  const stepActive = useCallback(
    (framesDelta: number) => {
      setPlaying(false);
      const target = controlTargetRef.current;
      if (target === "a") {
        const nextTimeA = Math.max(startA, Math.min(endA, anchorARef.current + deltaRef.current + framesDelta * stepSecondsA));
        const nextAnchorA = nextTimeA - deltaRef.current;
        anchorARef.current = nextAnchorA;
        setAnchorA(nextAnchorA);
        persistCurrentAnchors(nextTimeA, anchorBRef.current + deltaRef.current);
        return;
      }
      if (target === "b") {
        const nextTimeB = Math.max(startB, Math.min(endB, anchorBRef.current + deltaRef.current + framesDelta * stepSecondsB));
        const nextAnchorB = nextTimeB - deltaRef.current;
        anchorBRef.current = nextAnchorB;
        setAnchorB(nextAnchorB);
        persistCurrentAnchors(anchorARef.current + deltaRef.current, nextTimeB);
        return;
      }
      const next = clampDelta(deltaRef.current + framesDelta * stepSeconds, range);
      deltaRef.current = next;
      setDeltaSeconds(next);
    },
    [endA, endB, persistCurrentAnchors, range, startA, startB, stepSeconds, stepSecondsA, stepSecondsB]
  );

  const resetSync = useCallback(() => {
    setPlaying(false);
    anchorARef.current = defaultAnchorA;
    anchorBRef.current = defaultAnchorB;
    setAnchorA(defaultAnchorA);
    setAnchorB(defaultAnchorB);
    controlTargetRef.current = "both";
    setControlTarget("both");
    if (recordA && recordB) {
      void clearSavedCompareAnchors(recordA.id, recordB.id);
    }
  }, [defaultAnchorA, defaultAnchorB, recordA, recordB]);

  const togglePlay = useCallback(() => {
    setPlaying((current) => {
      if (!current) {
        const target = controlTargetRef.current;
        if (target === "a" && anchorARef.current + deltaRef.current >= endA - 0.02) {
          const resetA = startA - deltaRef.current;
          anchorARef.current = resetA;
          setAnchorA(resetA);
        } else if (target === "b" && anchorBRef.current + deltaRef.current >= endB - 0.02) {
          const resetB = startB - deltaRef.current;
          anchorBRef.current = resetB;
          setAnchorB(resetB);
        } else if (target === "both" && deltaRef.current >= range.maxDelta - 0.02) {
          deltaRef.current = range.minDelta;
          setDeltaSeconds(range.minDelta);
        }
      }
      return !current;
    });
  }, [endA, endB, range.maxDelta, range.minDelta, startA, startB]);

  const cycleSpeed = useCallback(() => {
    setSpeed((current) => {
      const idx = PLAYBACK_SPEEDS.indexOf(current);
      return PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length];
    });
  }, []);

  // Scrubber PanResponder
  const [trackWidth, setTrackWidth] = useState(0);
  const trackWidthRef = useRef(0);
  trackWidthRef.current = trackWidth;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const boundsRef = useRef({ startA, endA, startB, endB });
  boundsRef.current = { startA, endA, startB, endB };

  const seekFromTrackX = useCallback((x: number) => {
    const w = trackWidthRef.current;
    if (w <= 0) return;
    const ratio = Math.max(0, Math.min(1, x / w));
    setPlaying(false);
    const target = controlTargetRef.current;
    const bounds = boundsRef.current;
    if (target === "a") {
      const targetTimeA = bounds.startA + ratio * (bounds.endA - bounds.startA);
      const nextAnchorA = targetTimeA - deltaRef.current;
      anchorARef.current = nextAnchorA;
      setAnchorA(nextAnchorA);
      return;
    }
    if (target === "b") {
      const targetTimeB = bounds.startB + ratio * (bounds.endB - bounds.startB);
      const nextAnchorB = targetTimeB - deltaRef.current;
      anchorBRef.current = nextAnchorB;
      setAnchorB(nextAnchorB);
      return;
    }
    const r = rangeRef.current;
    const next = r.minDelta + ratio * r.spanSeconds;
    deltaRef.current = next;
    setDeltaSeconds(next);
  }, []);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => seekFromTrackX(evt.nativeEvent.locationX),
        onPanResponderMove: (evt) => seekFromTrackX(evt.nativeEvent.locationX),
        onPanResponderRelease: () => {
          if (controlTargetRef.current !== "both") {
            persistCurrentAnchors(
              anchorARef.current + deltaRef.current,
              anchorBRef.current + deltaRef.current
            );
          }
        }
      }),
    [persistCurrentAnchors, seekFromTrackX]
  );

  const progressRatio =
    controlTarget === "a"
      ? Math.max(0, Math.min(1, (synced.a.sourceTime - startA) / (endA - startA)))
      : controlTarget === "b"
        ? Math.max(0, Math.min(1, (synced.b.sourceTime - startB) / (endB - startB)))
        : range.spanSeconds > 0
          ? Math.max(0, Math.min(1, (deltaSeconds - range.minDelta) / range.spanSeconds))
          : 0;
  const zeroRatio = range.spanSeconds > 0 ? Math.max(0, Math.min(1, (0 - range.minDelta) / range.spanSeconds)) : 0;
  const relativeOffsetFromDefault = (anchorB - anchorA) - (defaultAnchorB - defaultAnchorA);
  const hasCustomAlignment =
    Math.abs(relativeOffsetFromDefault) > 0.005 ||
    Math.abs(anchorA - defaultAnchorA) > 0.005 ||
    Math.abs(anchorB - defaultAnchorB) > 0.005;

  if (!recordA || !recordB) return null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={handleClose}>
      <StatusBar style="light" />
      <View
        style={[
          styles.root,
          {
            paddingTop: Math.max(insets.top, spacing.sm),
            paddingBottom: Math.max(insets.bottom, spacing.sm),
            paddingLeft: insets.left,
            paddingRight: insets.right
          }
        ]}
      >
        {/* Top bar */}
        <View style={styles.header}>
          <View style={styles.lensToggle}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: mode === "skeleton" }}
              onPress={() => {
                setPlaying(false);
                setMode("skeleton");
              }}
              style={[styles.lensPill, mode === "skeleton" && styles.lensPillActive]}
            >
              <PersonStanding color={mode === "skeleton" ? tokens.graphite : tokens.surface} size={14} strokeWidth={2.4} />
              <AppText size={12} weight="bold" color={mode === "skeleton" ? tokens.graphite : tokens.surface}>
                Skeleton
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: mode === "video" }}
              onPress={() => {
                setPlaying(false);
                setMode("video");
              }}
              style={[styles.lensPill, mode === "video" && styles.lensPillActive]}
            >
              <Film color={mode === "video" ? tokens.graphite : tokens.surface} size={14} strokeWidth={2.4} />
              <AppText size={12} weight="bold" color={mode === "video" ? tokens.graphite : tokens.surface}>
                Video
              </AppText>
            </Pressable>
          </View>

          <View style={styles.headerRight}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Swap A and B jumps"
              onPress={() => {
                setPlaying(false);
                onSwap();
              }}
              style={styles.headerIconBtn}
            >
              <ArrowLeftRight color={tokens.surface} size={17} strokeWidth={2.3} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close comparison"
              onPress={handleClose}
              style={styles.headerIconBtn}
            >
              <X color={tokens.surface} size={18} strokeWidth={2.4} />
            </Pressable>
          </View>
        </View>

        {/* Dual Viewports */}
        {loading ? (
          <View style={styles.loadingPane}>
            <ActivityIndicator color={tokens.electric} size="large" />
            <AppText size={13} color={tokens.surfaceMuted}>
              Loading frames…
            </AppText>
          </View>
        ) : (
          <View style={[styles.stage, isLandscape && styles.stageLandscape]}>
            {/* Pane A */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={controlTarget === "a" ? "Lock both jumps together" : "Adjust only jump A"}
              onPress={() => selectControlTarget(controlTarget === "a" ? "both" : "a")}
              style={[
                styles.pane,
                controlTarget === "a" && styles.paneActiveA,
                controlTarget === "b" && styles.paneFrozen
              ]}
            >
              <View style={styles.viewport}>
                {mode === "skeleton" && framesA.length > 0 ? (
                  <CompareFrameWindow frames={framesA} index={synced.a.index} />
                ) : uriA ? (
                  <VideoView
                    player={playerA}
                    style={StyleSheet.absoluteFill}
                    contentFit="contain"
                    nativeControls={false}
                    surfaceType="textureView"
                  />
                ) : null}
                <View style={styles.paneOverlayTop} pointerEvents="none">
                  <View style={[styles.slotBadge, styles.slotBadgeA]}>
                    <AppText size={11} weight="bold" color={tokens.graphite}>
                      A
                    </AppText>
                  </View>
                  <AppText size={12} weight="semi" color={tokens.surface} numberOfLines={1} style={styles.paneTitle}>
                    {getRecordTitle(recordA)}
                    {recordA.tags?.[0] ? ` · #${recordA.tags[0]}` : ""}
                  </AppText>
                  <NumberText size={11} color={tokens.electric}>
                    {synced.a.sourceTime.toFixed(2)}s
                  </NumberText>
                </View>
              </View>
            </Pressable>

            {/* Pane B */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={controlTarget === "b" ? "Lock both jumps together" : "Adjust only jump B"}
              onPress={() => selectControlTarget(controlTarget === "b" ? "both" : "b")}
              style={[
                styles.pane,
                controlTarget === "b" && styles.paneActiveB,
                controlTarget === "a" && styles.paneFrozen
              ]}
            >
              <View style={styles.viewport}>
                {mode === "skeleton" && framesB.length > 0 ? (
                  <CompareFrameWindow frames={framesB} index={synced.b.index} />
                ) : uriB ? (
                  <VideoView
                    player={playerB}
                    style={StyleSheet.absoluteFill}
                    contentFit="contain"
                    nativeControls={false}
                    surfaceType="textureView"
                  />
                ) : null}
                <View style={styles.paneOverlayTop} pointerEvents="none">
                  <View style={[styles.slotBadge, styles.slotBadgeB]}>
                    <AppText size={11} weight="bold" color={tokens.graphite}>
                      B
                    </AppText>
                  </View>
                  <AppText size={12} weight="semi" color={tokens.surface} numberOfLines={1} style={styles.paneTitle}>
                    {getRecordTitle(recordB)}
                    {recordB.tags?.[0] ? ` · #${recordB.tags[0]}` : ""}
                  </AppText>
                  <NumberText size={11} color={tokens.surface}>
                    {synced.b.sourceTime.toFixed(2)}s
                  </NumberText>
                </View>
              </View>
            </Pressable>
          </View>
        )}

        {/* Control target bar: Both locked together, or adjust A / B individually */}
        <View style={styles.syncRow}>
          <View style={styles.targetSegmented}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: controlTarget === "both" }}
              onPress={() => selectControlTarget("both")}
              style={[styles.targetPill, controlTarget === "both" && styles.targetPillActive]}
            >
              <Link2 color={controlTarget === "both" ? tokens.graphite : tokens.surface} size={12} strokeWidth={2.5} />
              <AppText size={11} weight="bold" color={controlTarget === "both" ? tokens.graphite : tokens.surface}>
                Both
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: controlTarget === "a" }}
              onPress={() => selectControlTarget("a")}
              style={[styles.targetPill, controlTarget === "a" && styles.targetPillActive]}
            >
              <AppText size={11} weight="bold" color={controlTarget === "a" ? tokens.graphite : tokens.surface}>
                Jump A
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: controlTarget === "b" }}
              onPress={() => selectControlTarget("b")}
              style={[styles.targetPill, controlTarget === "b" && styles.targetPillActiveB]}
            >
              <AppText size={11} weight="bold" color={controlTarget === "b" ? tokens.graphite : tokens.surface}>
                Jump B
              </AppText>
            </Pressable>
          </View>

          <View style={styles.syncButtons}>
            <AppText size={11} weight="semi" color={controlTarget === "both" ? tokens.surfaceMuted : tokens.electric}>
              {controlTarget === "both"
                ? "Synced"
                : controlTarget === "a"
                  ? "Adjust A"
                  : "Adjust B"}
            </AppText>
            {hasCustomAlignment ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Reset alignment" onPress={resetSync} style={styles.resetSyncBtn}>
                <RotateCcw color={tokens.electric} size={13} strokeWidth={2.4} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Scrubber (drives Both, Jump A, or Jump B based on selection) */}
        <View style={styles.scrubberWrap}>
          <View
            style={styles.scrubberTrackHit}
            onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
            {...panResponder.panHandlers}
          >
            <View style={styles.scrubberTrack}>
              <View style={[styles.scrubberFill, { width: `${progressRatio * 100}%` }]} />
              {controlTarget === "both" ? (
                <View style={[styles.scrubberZeroTick, { left: `${zeroRatio * 100}%` }]} />
              ) : null}
              <View style={[styles.scrubberThumb, { left: `${progressRatio * 100}%` }]} />
            </View>
          </View>
        </View>

        {/* Transport Bar */}
        <View style={styles.transportRow}>
          <View style={styles.transportGroup}>
            <HoldableButton label="Previous frame" onPress={() => stepActive(-1)} style={styles.transportBtn}>
              <ChevronLeft color={tokens.surface} size={20} strokeWidth={2.4} />
            </HoldableButton>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={playing ? "Pause comparison" : "Play comparison"}
              onPress={togglePlay}
              style={styles.playBtn}
            >
              {playing ? (
                <Pause color={tokens.graphite} size={20} strokeWidth={2.6} />
              ) : (
                <Play color={tokens.graphite} size={20} strokeWidth={2.6} />
              )}
            </Pressable>
            <HoldableButton label="Next frame" onPress={() => stepActive(1)} style={styles.transportBtn}>
              <ChevronRight color={tokens.surface} size={20} strokeWidth={2.4} />
            </HoldableButton>
          </View>

          <View style={styles.transportGroup}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Playback speed ${speedLabel(speed)}`}
              onPress={cycleSpeed}
              style={styles.speedBtn}
            >
              <AppText size={10} weight="bold" color={tokens.surfaceMuted}>
                SPEED
              </AppText>
              <NumberText size={12} weight="bold" color={tokens.surface}>
                {speedLabel(speed)}
              </NumberText>
            </Pressable>
            <View style={styles.deltaBadge}>
              <AppText size={9} weight="bold" color={tokens.surfaceMuted}>
                {controlTarget === "both" ? "SYNC" : controlTarget === "a" ? "JUMP A" : "JUMP B"}
              </AppText>
              <NumberText size={11} weight="bold" color={controlTarget === "b" ? tokens.surface : tokens.electric}>
                {controlTarget === "both"
                  ? formatSignedSeconds(deltaSeconds)
                  : controlTarget === "a"
                    ? `${synced.a.sourceTime.toFixed(2)}s`
                    : `${synced.b.sourceTime.toFixed(2)}s`}
              </NumberText>
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function HoldableButton({
  label,
  onPress,
  style,
  children
}: {
  label: string;
  onPress: () => void;
  style: object;
  children: React.ReactNode;
}) {
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const delayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const heldRef = useRef(false);

  const stop = useCallback(() => {
    if (delayRef.current) {
      clearTimeout(delayRef.current);
      delayRef.current = null;
    }
    if (repeatRef.current) {
      clearInterval(repeatRef.current);
      repeatRef.current = null;
    }
  }, []);

  useEffect(() => stop, [stop]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPressIn={() => {
        heldRef.current = false;
        stop();
        delayRef.current = setTimeout(() => {
          delayRef.current = null;
          heldRef.current = true;
          onPressRef.current();
          repeatRef.current = setInterval(() => onPressRef.current(), FRAME_HOLD_REPEAT_MS);
        }, FRAME_HOLD_DELAY_MS);
      }}
      onPressOut={stop}
      onPress={() => {
        if (heldRef.current) return;
        stop();
        onPressRef.current();
      }}
      style={style}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#0e100d"
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  lensToggle: {
    flexDirection: "row",
    backgroundColor: "rgba(255,255,255,0.12)",
    borderRadius: radius.pill,
    padding: 3,
    gap: 2
  },
  lensPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  lensPillActive: {
    backgroundColor: tokens.electric
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm
  },
  headerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)"
  },
  loadingPane: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm
  },
  stage: {
    flex: 1,
    flexDirection: "column",
    gap: 4,
    paddingHorizontal: spacing.sm
  },
  stageLandscape: {
    flexDirection: "row"
  },
  pane: {
    flex: 1,
    borderRadius: radius.sm,
    borderWidth: 2,
    borderColor: "transparent",
    overflow: "hidden",
    backgroundColor: "#000000"
  },
  paneActiveA: {
    borderColor: tokens.electric
  },
  paneActiveB: {
    borderColor: tokens.surface
  },
  paneFrozen: {
    opacity: 0.72
  },
  viewport: {
    flex: 1
  },
  frameHidden: {
    opacity: 0
  },
  paneOverlayTop: {
    position: "absolute",
    top: 8,
    left: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: "rgba(14,16,13,0.72)"
  },
  slotBadge: {
    width: 20,
    height: 20,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center"
  },
  slotBadgeA: {
    backgroundColor: tokens.electric
  },
  slotBadgeB: {
    backgroundColor: tokens.surface
  },
  paneTitle: {
    flex: 1
  },
  syncRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.sm
  },
  targetSegmented: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
    borderRadius: radius.pill,
    padding: 3,
    gap: 2
  },
  targetPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill
  },
  targetPillActive: {
    backgroundColor: tokens.electric
  },
  targetPillActiveB: {
    backgroundColor: tokens.surface
  },
  syncButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  resetSyncBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(188,250,24,0.16)"
  },
  scrubberWrap: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  scrubberTrackHit: {
    height: 30,
    justifyContent: "center"
  },
  scrubberTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255,255,255,0.2)",
    justifyContent: "center"
  },
  scrubberFill: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: tokens.electric
  },
  scrubberZeroTick: {
    position: "absolute",
    top: -4,
    width: 2,
    height: 14,
    marginLeft: -1,
    backgroundColor: "rgba(255,255,255,0.65)"
  },
  scrubberThumb: {
    position: "absolute",
    width: 16,
    height: 16,
    marginLeft: -8,
    borderRadius: 999,
    backgroundColor: tokens.electric,
    borderWidth: 2,
    borderColor: tokens.graphite
  },
  transportRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm
  },
  transportGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm
  },
  transportBtn: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)"
  },
  playBtn: {
    width: 46,
    height: 40,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.electric
  },
  speedBtn: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    borderRadius: radius.sm,
    backgroundColor: "rgba(255,255,255,0.14)"
  },
  deltaBadge: {
    minWidth: 58,
    alignItems: "flex-end"
  }
});
