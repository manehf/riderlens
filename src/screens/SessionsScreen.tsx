import { Columns2, FileVideo, Lock, Settings, Sparkles, TrendingUp, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Image, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { CompareModal } from "../components/CompareModal";
import { EvolutionModal } from "../components/EvolutionModal";
import { RecordCard } from "../components/RecordCard";
import { ShareJumpModal } from "../components/ShareJumpModal";
import { SettingsSheet } from "./SettingsSheet";
import { AppText, BrandHeader, Card, Chip, NumberText } from "../components/ui";
import type { RiderLensStore } from "../hooks/useRiderLensMvp";
import { useKeyboardNudge } from "../hooks/useKeyboardNudge";
import { getRecordTitle, getSystemTags } from "../services/analysis";
import { isComparableRecord } from "../services/comparisonSync";
import { effectiveJumpType, JUMP_TYPE_LABELS } from "../services/jumpCoach";
import { radius, spacing, tokens } from "../theme/tokens";
import type { JumpRecord } from "../types/domain";

type SessionsScreenProps = {
  store: RiderLensStore;
  externalOpenRecordId?: string;
  onExternalOpenConsumed?: () => void;
};

// One active tag filter at a time. Records are phone-scale (tens, not
// thousands), so chips beat a search box — no keyboard on the trail.
function recordTags(record: JumpRecord): string[] {
  return [...getSystemTags(record), ...(record.tags ?? [])];
}

function matchesFilter(record: JumpRecord, filter: string | undefined): boolean {
  if (!filter) return true;
  return recordTags(record).some((tag) => tag.toLowerCase() === filter.toLowerCase());
}

export function SessionsScreen({ store, externalOpenRecordId, onExternalOpenConsumed }: SessionsScreenProps) {
  const [filter, setFilter] = useState<string | undefined>();
  // The library is just the grid; a tapped record opens in a full-screen sheet.
  const [openRecordId, setOpenRecordId] = useState<string | undefined>();
  const [shareOverlayOpen, setShareOverlayOpen] = useState(false);

  useEffect(() => {
    if (!externalOpenRecordId) return;
    setOpenRecordId(externalOpenRecordId);
    onExternalOpenConsumed?.();
  }, [externalOpenRecordId, onExternalOpenConsumed]);
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [evolutionOpen, setEvolutionOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Pull-to-refresh = "nudge my queued records now" instead of waiting for the
  // 30s auto-retry probe. The grid itself is local state and always current.
  async function handleRefresh() {
    setRefreshing(true);
    try {
      await store.retryPendingRecords();
    } finally {
      setRefreshing(false);
    }
  }
  const sheetScrollRef = useRef<ScrollView>(null);
  const keyboardNudge = useKeyboardNudge(sheetScrollRef);

  const tags = useMemo(() => {
    const seen = new Map<string, string>();
    for (const record of store.records) {
      for (const tag of recordTags(record)) {
        const key = tag.toLowerCase();
        if (!seen.has(key)) seen.set(key, tag);
      }
    }
    return [...seen.values()];
  }, [store.records]);

  const filtered = useMemo(
    () => store.records.filter((record) => matchesFilter(record, filter)),
    [filter, store.records]
  );

  const openRecord = store.records.find((record) => record.id === openRecordId);
  const comparableCount = useMemo(
    () => store.records.filter(isComparableRecord).length,
    [store.records]
  );
  const canCompare = comparableCount >= 2;
  const filteredReviewedCount = useMemo(
    () => filtered.filter((record) => record.status === "ready" && Boolean(record.coachReview)).length,
    [filtered]
  );
  const canShowEvolution = filteredReviewedCount >= 2;
  const compareRecordA = compareIds[0] ? store.records.find((record) => record.id === compareIds[0]) : undefined;
  const compareRecordB = compareIds[1] ? store.records.find((record) => record.id === compareIds[1]) : undefined;
  const compareModalOpen = Boolean(compareRecordA && compareRecordB);
  const showFilters = tags.length > 0 || canCompare || canShowEvolution;
  const pro = store.analysisAccess;
  const firstResultTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFirstResultPaywallRef = useRef(false);
  const pendingSettingsUpgradeRef = useRef(false);
  const pendingEvolutionUpgradeRef = useRef(false);
  const pendingRecordUpgradeSourceRef = useRef<"ai_coach_limit" | "rebuild_limit" | null>(null);

  function exitCompareMode() {
    setCompareMode(false);
    setCompareIds([]);
  }

  function handlePosterPress(record: JumpRecord) {
    if (!compareMode) {
      setOpenRecordId(record.id);
      return;
    }
    if (!isComparableRecord(record)) return;
    setCompareIds((current) => {
      if (current.includes(record.id)) {
        return current.filter((id) => id !== record.id);
      }
      if (current.length >= 2) return [current[0], record.id];
      return [...current, record.id];
    });
  }

  function swapComparePair() {
    setCompareIds((current) => (current.length === 2 ? [current[1], current[0]] : current));
  }

  useEffect(
    () => () => {
      if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
    },
    []
  );

  function flushOpenRecordPaywall() {
    const explicitSource = pendingRecordUpgradeSourceRef.current;
    if (explicitSource) {
      pendingRecordUpgradeSourceRef.current = null;
      pendingFirstResultPaywallRef.current = false;
      if (firstResultTimerRef.current) {
        clearTimeout(firstResultTimerRef.current);
        firstResultTimerRef.current = null;
      }
      void pro.upgrade({
        paywall_source: explicitSource,
        free_used: pro.freeUsed,
        free_limit: pro.freeLimit,
        free_remaining: pro.freeRemaining,
        ai_free_used: pro.aiFreeUsed,
        ai_free_limit: pro.aiFreeLimit,
        ai_free_remaining: pro.aiFreeRemaining
      });
      return;
    }
    if (!pendingFirstResultPaywallRef.current) return;
    pendingFirstResultPaywallRef.current = false;
    if (firstResultTimerRef.current) {
      clearTimeout(firstResultTimerRef.current);
      firstResultTimerRef.current = null;
    }
    pro.presentFirstResultPaywall();
  }

  function flushEvolutionUpgrade() {
    if (!pendingEvolutionUpgradeRef.current) return;
    pendingEvolutionUpgradeRef.current = false;
    if (firstResultTimerRef.current) {
      clearTimeout(firstResultTimerRef.current);
      firstResultTimerRef.current = null;
    }
    void pro.upgrade({
      paywall_source: "evolution_gate",
      free_used: pro.freeUsed,
      free_limit: pro.freeLimit,
      free_remaining: pro.freeRemaining,
      ai_free_used: pro.aiFreeUsed,
      ai_free_limit: pro.aiFreeLimit,
      ai_free_remaining: pro.aiFreeRemaining
    });
  }

  function requestUpgradeFromOpenRecord(source: "ai_coach_limit" | "rebuild_limit") {
    pendingRecordUpgradeSourceRef.current = source;
    pendingFirstResultPaywallRef.current = false;
    setShareOverlayOpen(false);
    setOpenRecordId(undefined);
    if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
    if (Platform.OS !== "ios") {
      firstResultTimerRef.current = setTimeout(flushOpenRecordPaywall, 300);
    }
  }

  function requestUpgradeFromEvolution() {
    pendingEvolutionUpgradeRef.current = true;
    setEvolutionOpen(false);
    if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
    if (Platform.OS !== "ios") {
      firstResultTimerRef.current = setTimeout(flushEvolutionUpgrade, 300);
    }
  }

  function flushSettingsUpgrade() {
    if (!pendingSettingsUpgradeRef.current) return;
    pendingSettingsUpgradeRef.current = false;
    if (firstResultTimerRef.current) {
      clearTimeout(firstResultTimerRef.current);
      firstResultTimerRef.current = null;
    }
    void pro.upgrade({
      paywall_source: "settings",
      free_used: pro.freeUsed,
      free_limit: pro.freeLimit,
      free_remaining: pro.freeRemaining
    });
  }

  function closeOpenRecord() {
    const viewedReady = openRecord?.status === "ready";
    setShareOverlayOpen(false);
    setOpenRecordId(undefined);
    if (viewedReady && pro.available && pro.ready && !pro.isPro && !pro.firstResultPaywallShown) {
      pendingFirstResultPaywallRef.current = true;
      if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
      // On iOS, Modal onDismiss fires once UIKit finishes tearing down the sheet.
      // Android does not reliably emit onDismiss, so keep a fallback timer.
      if (Platform.OS !== "ios") {
        firstResultTimerRef.current = setTimeout(flushOpenRecordPaywall, 300);
      }
    }
  }

  function requestUpgradeFromSettings() {
    pendingSettingsUpgradeRef.current = true;
    setSettingsOpen(false);
    if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
    if (Platform.OS !== "ios") {
      firstResultTimerRef.current = setTimeout(flushSettingsUpgrade, 300);
    }
  }

  return (
    <View style={styles.root}>
      <BrandHeader
        subtitle="Film it. Frame it. Understand it."
        action={
          <View style={styles.headerActions}>
            {pro.available ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={pro.isPro ? "RiderLens Pro active" : "Upgrade to RiderLens Pro"}
                onPress={() => {
                  if (pro.isPro) {
                    setSettingsOpen(true);
                    return;
                  }
                  void pro.upgrade({
                    paywall_source: "header_badge",
                    free_used: pro.freeUsed,
                    free_limit: pro.freeLimit,
                    free_remaining: pro.freeRemaining
                  });
                }}
                style={({ pressed }) => [
                  styles.proBadge,
                  pro.isPro ? styles.proBadgeActive : styles.proBadgeFree,
                  pressed && styles.headerActionPressed
                ]}
              >
                <Sparkles color={pro.isPro ? tokens.electric : tokens.graphite} size={12} strokeWidth={2.5} />
                <AppText
                  weight="bold"
                  size={11}
                  color={pro.isPro ? tokens.electric : tokens.graphite}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.15}
                >
                  {pro.isPro ? "PRO" : pro.freeRemaining > 0 ? `${pro.freeRemaining} free` : "Go Pro"}
                </AppText>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Settings"
              onPress={() => setSettingsOpen(true)}
              style={({ pressed }) => [styles.settingsButton, pressed && styles.headerActionPressed]}
            >
              <Settings color={tokens.text} size={20} strokeWidth={2.2} />
            </Pressable>
          </View>
        }
      />
      {/* Virtualized grid: only visible posters are mounted, so the library
          scales to hundreds of records without holding every decoded image. */}
      <FlatList
        data={filtered}
        numColumns={2}
        keyExtractor={(record) => record.id}
        renderItem={({ item }) => {
          const slotIndex = compareIds.indexOf(item.id);
          const compareSlot = slotIndex === 0 ? "A" : slotIndex === 1 ? "B" : undefined;
          return (
            <PosterCell
              record={item}
              compareMode={compareMode}
              compareSlot={compareSlot}
              disabled={compareMode && !isComparableRecord(item)}
              onPress={() => handlePosterPress(item)}
            />
          );
        }}
        columnWrapperStyle={styles.gridRow}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        windowSize={7}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={tokens.green} />}
        ListHeaderComponent={
          showFilters || compareMode ? (
            <View style={styles.listHeaderStack}>
              {showFilters ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                  {canCompare ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: compareMode }}
                      onPress={() => (compareMode ? exitCompareMode() : setCompareMode(true))}
                      style={[styles.compareChip, compareMode && styles.compareChipActive]}
                    >
                      <Columns2 color={compareMode ? tokens.graphite : tokens.text} size={13} strokeWidth={2.4} />
                      <AppText size={12} weight="bold" color={compareMode ? tokens.graphite : tokens.text}>
                        Compare
                      </AppText>
                    </Pressable>
                  ) : null}
                  {canShowEvolution ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        if (compareMode) exitCompareMode();
                        setEvolutionOpen(true);
                      }}
                      style={styles.evolutionChip}
                    >
                      <TrendingUp color={tokens.green} size={13} strokeWidth={2.4} />
                      <AppText size={12} weight="bold" color={tokens.green}>
                        Evolution
                      </AppText>
                      {pro.available && !pro.isPro ? (
                        <Lock color={tokens.green} size={11} strokeWidth={2.5} />
                      ) : null}
                    </Pressable>
                  ) : null}
                  {tags.length > 0 ? (
                    <FilterChip label="All" active={!filter} onPress={() => setFilter(undefined)} />
                  ) : null}
                  {tags.map((tag) => (
                    <FilterChip
                      key={`tag-${tag}`}
                      label={`# ${tag}`}
                      active={filter === tag}
                      onPress={() => setFilter(tag)}
                    />
                  ))}
                </ScrollView>
              ) : null}
              {compareMode ? (
                <View style={styles.compareBanner}>
                  <View style={styles.compareBannerText}>
                    <AppText size={13} weight="bold" color={tokens.surface}>
                      {compareIds.length === 0 ? "Pick jump A" : "Pick jump B to compare"}
                    </AppText>
                    <AppText size={11} color={tokens.surfaceMuted}>
                      Select any 2 analyzed jumps — filter by tag to compare the same spot or two riders.
                    </AppText>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel comparison"
                    onPress={exitCompareMode}
                    style={styles.compareCancel}
                  >
                    <AppText size={12} weight="bold" color={tokens.electric}>
                      Cancel
                    </AppText>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ) : null
        }
        ListEmptyComponent={
          store.records.length === 0 ? (
            <Card style={styles.emptyCard}>
              <View style={styles.emptyIcon}>
                <FileVideo color={tokens.green} size={20} />
              </View>
              <View style={styles.emptyText}>
                <AppText weight="bold">No records yet</AppText>
                <AppText color={tokens.textMuted} size={13}>
                  Film from the side, close enough that the rider fills the frame — then tap + to pick the clip.
                </AppText>
              </View>
            </Card>
          ) : (
            <AppText color={tokens.textMuted} size={13}>
              No records match this filter.
            </AppText>
          )
        }
      />

      <Modal
        visible={Boolean(openRecord)}
        animationType="slide"
        presentationStyle="pageSheet"
        supportedOrientations={["portrait"]}
        onRequestClose={closeOpenRecord}
        onDismiss={flushOpenRecordPaywall}
      >
        {openRecord ? (
          <SafeAreaView style={styles.sheetRoot} edges={["top", "bottom"]}>
            <View style={styles.sheetHeader}>
              <View style={styles.sheetHeaderText}>
                <AppText weight="bold" size={17}>
                  {getRecordTitle(openRecord)}
                </AppText>
                <AppText color={tokens.textMuted} size={12}>
                  <NumberText size={12} color={tokens.textMuted}>
                    {openRecord.windowStart.toFixed(1)}s–{openRecord.windowEnd.toFixed(1)}s
                  </NumberText>
                </AppText>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close record"
                onPress={closeOpenRecord}
                style={styles.sheetClose}
              >
                <X color={tokens.text} size={20} strokeWidth={2.4} />
              </Pressable>
            </View>
            <ScrollView
              ref={sheetScrollRef}
              contentContainerStyle={styles.sheetContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              scrollEventThrottle={32}
              onScroll={keyboardNudge.onScroll}
            >
              <RecordCard
                record={openRecord}
                showTitle={false}
                flush
                onExportVideo={store.exportRecordVideo}
                onShareLink={store.shareRecordLink}
                onOpenShareModal={() => setShareOverlayOpen(true)}
                onRequestCoachReview={store.reviewRecordWithAi}
                onCorrectJumpType={store.setRecordJumpType}
                isPro={pro.isPro}
                proAvailable={pro.available}
                aiFreeRemaining={pro.aiFreeRemaining}
                aiCoachBusy={pro.aiCoachBusy}
                onRequestAiUpgrade={() => requestUpgradeFromOpenRecord("ai_coach_limit")}
                onRequestRebuildUpgrade={() => requestUpgradeFromOpenRecord("rebuild_limit")}
                profileName={store.profile.name}
                onRetry={(record) => store.retryRecord(record.id)}
                onReprocess={(record) => {
                  setShareOverlayOpen(false);
                  setOpenRecordId(undefined);
                  store.reprocessRecord(record.id);
                }}
                onDelete={(record) => {
                  setShareOverlayOpen(false);
                  setOpenRecordId(undefined);
                  store.deleteRecord(record.id);
                }}
                onAddTag={store.addRecordTag}
                onRemoveTag={store.removeRecordTag}
                tagSuggestions={store.knownTags}
              />
            </ScrollView>
            <ShareJumpModal
              visible={shareOverlayOpen}
              inline
              record={openRecord}
              profileName={store.profile.name}
              onPublishShare={store.publishRecordShare}
              onClose={() => setShareOverlayOpen(false)}
            />
          </SafeAreaView>
        ) : null}
      </Modal>

      <CompareModal
        visible={compareModalOpen}
        recordA={compareRecordA}
        recordB={compareRecordB}
        onSwap={swapComparePair}
        onClose={exitCompareMode}
      />

      <EvolutionModal
        visible={evolutionOpen}
        tag={filter}
        records={filtered}
        isPro={pro.isPro}
        proAvailable={pro.available}
        onFetchReport={store.requestEvolutionWithAi}
        onRequestUpgrade={requestUpgradeFromEvolution}
        onClose={() => setEvolutionOpen(false)}
        onDismiss={flushEvolutionUpgrade}
      />

      <SettingsSheet
        store={store}
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onRequestUpgrade={requestUpgradeFromSettings}
        onDismiss={flushSettingsUpgrade}
      />
    </View>
  );
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.filterChip, active && styles.filterChipActive]}
    >
      <AppText size={12} weight="bold" color={active ? tokens.electric : tokens.textMuted}>
        {label}
      </AppText>
    </Pressable>
  );
}

function PosterCell({
  record,
  onPress,
  compareMode = false,
  compareSlot,
  disabled = false
}: {
  record: JumpRecord;
  onPress: () => void;
  compareMode?: boolean;
  compareSlot?: "A" | "B";
  disabled?: boolean;
}) {
  const tags = recordTags(record);
  const jumpType = effectiveJumpType(record);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        compareMode
          ? `Select ${getRecordTitle(record)} for comparison${compareSlot ? `, slot ${compareSlot}` : ""}`
          : `Review ${getRecordTitle(record)} record`
      }
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.cell,
        compareSlot && styles.cellSelected,
        disabled && styles.cellDisabled
      ]}
    >
      <View style={styles.poster}>
        {record.posterUri ? (
          <Image source={{ uri: record.posterUri }} style={styles.posterImage} resizeMode="cover" resizeMethod="resize" />
        ) : (
          <View style={styles.posterPlaceholder}>
            <FileVideo color={tokens.textMuted} size={22} />
          </View>
        )}
        {compareSlot ? (
          <View style={styles.compareSlotBadge}>
            <AppText size={12} weight="bold" color={tokens.graphite}>
              {compareSlot}
            </AppText>
          </View>
        ) : null}
        {record.status !== "ready" ? (
          <View style={styles.posterStatus}>
            <Chip tone={record.status === "failed" ? "red" : "amber"}>
              {record.status === "failed" ? "Failed" : record.analysisJobId ? "Waiting for analysis" : record.status === "processing" ? "Processing" : "Queued"}
            </Chip>
          </View>
        ) : jumpType ? (
          <View style={styles.posterTypeBadge}>
            <AppText size={10} weight="bold" color={jumpType === "crash" ? "#ff9f9f" : tokens.electric} numberOfLines={1}>
              {JUMP_TYPE_LABELS[jumpType]}
            </AppText>
          </View>
        ) : null}
      </View>
      <View style={styles.cellBody}>
        <AppText weight="bold" size={13}>
          {getRecordTitle(record)}
        </AppText>
        {tags.length > 0 ? (
          <AppText color={tokens.green} size={11} weight="semi" numberOfLines={1}>
            {tags.map((tag) => `# ${tag}`).join("  ")}
          </AppText>
        ) : record.origin === "shared" && record.sharedByName ? (
          <AppText color={tokens.textMuted} size={11} numberOfLines={1}>
            Shared by {record.sharedByName}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  headerActionPressed: {
    opacity: 0.8
  },
  proBadge: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: radius.pill,
    paddingHorizontal: 10
  },
  proBadgeFree: {
    backgroundColor: tokens.electric
  },
  proBadgeActive: {
    backgroundColor: tokens.graphite
  },
  settingsButton: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: tokens.surfaceMuted
  },
  content: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingBottom: 120
  },
  listHeaderStack: {
    gap: spacing.sm
  },
  filterRow: {
    gap: spacing.sm
  },
  compareChip: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: tokens.border,
    backgroundColor: tokens.surface,
    paddingHorizontal: 12
  },
  compareChipActive: {
    backgroundColor: tokens.electric,
    borderColor: tokens.graphite
  },
  evolutionChip: {
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: tokens.electric,
    backgroundColor: tokens.electricSoft,
    paddingHorizontal: 12
  },
  compareBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    borderRadius: radius.sm,
    backgroundColor: tokens.graphite,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  compareBannerText: {
    flex: 1,
    gap: 2
  },
  compareCancel: {
    paddingHorizontal: 8,
    paddingVertical: 6
  },
  filterChip: {
    minHeight: 30,
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: tokens.border,
    backgroundColor: tokens.surface,
    paddingHorizontal: 12
  },
  filterChipActive: {
    backgroundColor: tokens.graphite,
    borderColor: tokens.graphite
  },
  emptyCard: {
    minHeight: 112,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md
  },
  emptyIcon: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    backgroundColor: tokens.electricSoft
  },
  emptyText: {
    flex: 1,
    gap: 3
  },
  gridRow: {
    gap: spacing.md
  },
  cell: {
    flex: 1,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: tokens.border,
    backgroundColor: tokens.surface,
    overflow: "hidden"
  },
  cellSelected: {
    borderColor: tokens.graphite,
    borderWidth: 2
  },
  cellDisabled: {
    opacity: 0.45
  },
  compareSlotBadge: {
    position: "absolute",
    top: 8,
    left: 8,
    width: 26,
    height: 26,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.electric,
    borderWidth: 1.5,
    borderColor: tokens.graphite
  },
  poster: {
    width: "100%",
    aspectRatio: 16 / 10,
    backgroundColor: tokens.graphite
  },
  posterImage: {
    width: "100%",
    height: "100%"
  },
  posterPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.surfaceMuted
  },
  posterStatus: {
    position: "absolute",
    top: 6,
    right: 6
  },
  posterTypeBadge: {
    position: "absolute",
    left: 6,
    bottom: 6,
    maxWidth: "88%",
    borderRadius: radius.pill,
    backgroundColor: "rgba(16,20,17,0.82)",
    paddingHorizontal: 8,
    paddingVertical: 3
  },
  cellBody: {
    gap: 2,
    padding: spacing.sm
  },
  sheetRoot: {
    flex: 1,
    backgroundColor: tokens.background
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md
  },
  sheetHeaderText: {
    flex: 1,
    gap: 2
  },
  sheetClose: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: tokens.surfaceMuted
  },
  sheetContent: {
    // The record card is flush: the viewer runs edge-to-edge and the card's
    // own sections restore their side padding.
    paddingBottom: spacing.xl
  }
});
