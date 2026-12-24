import * as ScreenOrientation from "expo-screen-orientation";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Film,
  Minus,
  Pause,
  PersonStanding,
  Play,
  Plus,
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
  computeFrameStepSeconds,
  computeSyncedPairState,
  computeSyncRange,
  formatSignedSeconds,
  pickDefaultSyncAnchor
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
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);

  const [framesA, setFramesA] = useState<FilmstripFrame[]>([]);
  const [framesB, setFramesB] = useState<FilmstripFrame[]>([]);
  const [anchorA, setAnchorA] = useState(0);
  const [anchorB, setAnchorB] = useState(0);
  const [defaultAnchorB, setDefaultAnchorB] = useState(0);
  const [deltaSeconds, setDeltaSeconds] = useState(0);

  const deltaRef = useRef(0);
  deltaRef.current = deltaSeconds;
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
      recordB.detailUri ? loadRecordDetail(recordB.id, recordB.detailUri).catch(() => undefined) : Promise.resolve(undefined)
    ]).then(([detailA, detailB]) => {
      if (!active) return;
      const nextFramesA = detailA?.filmstrip ?? [];
      const nextFramesB = detailB?.filmstrip ?? [];
      const nextAnchorA = pickDefaultSyncAnchor(recordA, nextFramesA);
      const nextAnchorB = pickDefaultSyncAnchor(recordB, nextFramesB);
      setFramesA(nextFramesA);
      setFramesB(nextFramesB);
      setAnchorA(nextAnchorA);
      setAnchorB(nextAnchorB);
      setDefaultAnchorB(nextAnchorB);
      // Start at the shared beginning so Play runs through approach → takeoff → landing.
      const range = computeSyncRange(
        nextFramesA,
        nextAnchorA,
        nextFramesB,
        nextAnchorB,
        recordA.windowStart,
        recordA.windowEnd,
        recordB.windowStart,
        recordB.windowEnd
      );
      setDeltaSeconds(range.minDelta);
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

  const stepSeconds = useMemo(
    () => Math.min(computeFrameStepSeconds(framesA), computeFrameStepSeconds(framesB)),
    [framesA, framesB]
  );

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

    const syncNativePlayers = (nextDelta: number, forceSeek: boolean) => {
      if (!useNativeDualPlayback) return;
      const state = computeSyncedPairState({
        framesA,
        anchorA,
        windowStartA: recordA?.windowStart ?? 0,
        windowEndA: recordA?.windowEnd ?? 1,
        framesB,
        anchorB,
        windowStartB: recordB?.windowStart ?? 0,
        windowEndB: recordB?.windowEnd ?? 1,
        deltaSeconds: nextDelta
      });

      const activeA = !state.a.beforeStart && !state.a.afterEnd;
      const activeB = !state.b.beforeStart && !state.b.afterEnd;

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

    syncNativePlayers(deltaRef.current, true);

    const intervalMs = useNativeDualPlayback ? 45 : Math.max(16, Math.round((stepSeconds * 1000) / speed));
    const timer = setInterval(() => {
      if (!playingRef.current) return;
      const now = Date.now();
      const dt = ((now - lastTick) / 1000) * speed;
      lastTick = now;

      let next = deltaRef.current + dt;
      let looped = false;
      if (next >= range.maxDelta) {
        next = range.minDelta;
        looped = true;
      }
      deltaRef.current = next;
      setDeltaSeconds(next);
      syncNativePlayers(next, looped);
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
    anchorA,
    anchorB,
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
    stepSeconds,
    useNativeDualPlayback,
    visible
  ]);

  const stepBoth = useCallback(
    (framesDelta: number) => {
      setPlaying(false);
      setDeltaSeconds((current) => clampDelta(current + framesDelta * stepSeconds, range));
    },
    [range, stepSeconds]
  );

  const nudgeB = useCallback(
    (framesDelta: number) => {
      setPlaying(false);
      const stepB = computeFrameStepSeconds(framesB);
      setAnchorB((current) => current + framesDelta * stepB);
    },
    [framesB]
  );

  const resetSyncB = useCallback(() => {
    setPlaying(false);
    setAnchorB(defaultAnchorB);
  }, [defaultAnchorB]);

  const togglePlay = useCallback(() => {
    setPlaying((current) => {
      if (!current && deltaRef.current >= range.maxDelta - 0.02) {
        deltaRef.current = range.minDelta;
        setDeltaSeconds(range.minDelta);
      }
      return !current;
    });
  }, [range.maxDelta, range.minDelta]);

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

  const seekFromTrackX = useCallback((x: number) => {
    const w = trackWidthRef.current;
    if (w <= 0) return;
    const ratio = Math.max(0, Math.min(1, x / w));
    const r = rangeRef.current;
    setPlaying(false);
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
        onPanResponderMove: (evt) => seekFromTrackX(evt.nativeEvent.locationX)
      }),
    [seekFromTrackX]
  );

  const progressRatio = range.spanSeconds > 0 ? Math.max(0, Math.min(1, (deltaSeconds - range.minDelta) / range.spanSeconds)) : 0;
  const zeroRatio = range.spanSeconds > 0 ? Math.max(0, Math.min(1, (0 - range.minDelta) / range.spanSeconds)) : 0;
  const bOffsetFromDefault = anchorB - defaultAnchorB;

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
            <View style={styles.pane}>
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
            </View>

            {/* Pane B */}
            <View style={styles.pane}>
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
            </View>
          </View>
        )}

        {/* Sync alignment bar for Clip B */}
        <View style={styles.syncRow}>
          <View style={styles.syncLabelGroup}>
            <AppText size={11} weight="bold" color={tokens.surfaceMuted}>
              ALIGN B
            </AppText>
            <NumberText size={11} weight="bold" color={Math.abs(bOffsetFromDefault) > 0.005 ? tokens.electric : tokens.surfaceMuted}>
              {formatSignedSeconds(bOffsetFromDefault)}
            </NumberText>
          </View>
          <View style={styles.syncButtons}>
            <HoldableButton label="Nudge jump B earlier by 1 frame" onPress={() => nudgeB(-1)} style={styles.nudgeBtn}>
              <Minus color={tokens.surface} size={14} strokeWidth={2.5} />
              <AppText size={11} weight="bold" color={tokens.surface}>
                1f
              </AppText>
            </HoldableButton>
            <HoldableButton label="Nudge jump B later by 1 frame" onPress={() => nudgeB(1)} style={styles.nudgeBtn}>
              <Plus color={tokens.surface} size={14} strokeWidth={2.5} />
              <AppText size={11} weight="bold" color={tokens.surface}>
                1f
              </AppText>
            </HoldableButton>
            {Math.abs(bOffsetFromDefault) > 0.005 ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Reset jump B alignment" onPress={resetSyncB} style={styles.resetSyncBtn}>
                <RotateCcw color={tokens.electric} size={13} strokeWidth={2.4} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Unified Scrubber */}
        <View style={styles.scrubberWrap}>
          <View
            style={styles.scrubberTrackHit}
            onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
            {...panResponder.panHandlers}
          >
            <View style={styles.scrubberTrack}>
              <View style={[styles.scrubberFill, { width: `${progressRatio * 100}%` }]} />
              <View style={[styles.scrubberZeroTick, { left: `${zeroRatio * 100}%` }]} />
              <View style={[styles.scrubberThumb, { left: `${progressRatio * 100}%` }]} />
            </View>
          </View>
        </View>

        {/* Transport Bar */}
        <View style={styles.transportRow}>
          <View style={styles.transportGroup}>
            <HoldableButton label="Previous frame" onPress={() => stepBoth(-1)} style={styles.transportBtn}>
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
            <HoldableButton label="Next frame" onPress={() => stepBoth(1)} style={styles.transportBtn}>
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
                SYNC
              </AppText>
              <NumberText size={11} weight="bold" color={tokens.electric}>
                {formatSignedSeconds(deltaSeconds)}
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
    overflow: "hidden",
    backgroundColor: "#000000"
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
    paddingTop: spacing.sm
  },
  syncLabelGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm
  },
  syncButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  nudgeBtn: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255,255,255,0.14)"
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
