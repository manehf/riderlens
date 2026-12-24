import { FileVideo, Settings, Sparkles, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Image, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { RecordCard } from "../components/RecordCard";
import { SettingsSheet } from "./SettingsSheet";
import { AppText, BrandHeader, Card, Chip, NumberText } from "../components/ui";
import type { RiderLensStore } from "../hooks/useRiderLensMvp";
import { useKeyboardNudge } from "../hooks/useKeyboardNudge";
import { getRecordTitle, getSystemTags } from "../services/analysis";
import { radius, spacing, tokens } from "../theme/tokens";
import type { JumpRecord } from "../types/domain";

type SessionsScreenProps = {
  store: RiderLensStore;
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

export function SessionsScreen({ store }: SessionsScreenProps) {
  const [filter, setFilter] = useState<string | undefined>();
  // The library is just the grid; a tapped record opens in a full-screen sheet.
  const [openRecordId, setOpenRecordId] = useState<string | undefined>();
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
  const showFilters = tags.length > 0;
  const pro = store.analysisAccess;
  const firstResultTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
    },
    []
  );

  function closeOpenRecord() {
    const viewedReady = openRecord?.status === "ready";
    setOpenRecordId(undefined);
    if (viewedReady && pro.available && pro.ready && !pro.isPro && !pro.firstResultPaywallShown) {
      if (firstResultTimerRef.current) clearTimeout(firstResultTimerRef.current);
      // Let iOS finish dismissing the pageSheet modal before presenting the native paywall.
      firstResultTimerRef.current = setTimeout(() => {
        pro.presentFirstResultPaywall();
      }, 350);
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
                <Sparkles color={pro.isPro ? tokens.electric : tokens.graphite} size={13} strokeWidth={2.5} />
                <AppText weight="bold" size={12} color={pro.isPro ? tokens.electric : tokens.graphite} numberOfLines={1}>
                  {pro.isPro ? "PRO" : pro.freeRemaining > 0 ? `${pro.freeRemaining} left · Pro` : "Start trial"}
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
        renderItem={({ item }) => <PosterCell record={item} onPress={() => setOpenRecordId(item.id)} />}
        columnWrapperStyle={styles.gridRow}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        windowSize={7}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={tokens.green} />}
        ListHeaderComponent={
          showFilters ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
              <FilterChip label="All" active={!filter} onPress={() => setFilter(undefined)} />
              {tags.map((tag) => (
                <FilterChip
                  key={`tag-${tag}`}
                  label={`# ${tag}`}
                  active={filter === tag}
                  onPress={() => setFilter(tag)}
                />
              ))}
            </ScrollView>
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
                onRetry={(record) => store.retryRecord(record.id)}
                onReprocess={(record) => {
                  setOpenRecordId(undefined);
                  store.reprocessRecord(record.id);
                }}
                onDelete={(record) => {
                  setOpenRecordId(undefined);
                  store.deleteRecord(record.id);
                }}
                onAddTag={store.addRecordTag}
                onRemoveTag={store.removeRecordTag}
                tagSuggestions={store.knownTags}
              />
            </ScrollView>
          </SafeAreaView>
        ) : null}
      </Modal>

      <SettingsSheet store={store} visible={settingsOpen} onClose={() => setSettingsOpen(false)} />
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

function PosterCell({ record, onPress }: { record: JumpRecord; onPress: () => void }) {
  const tags = recordTags(record);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Review ${getRecordTitle(record)} record`}
      onPress={onPress}
      style={styles.cell}
    >
      <View style={styles.poster}>
        {record.posterUri ? (
          <Image source={{ uri: record.posterUri }} style={styles.posterImage} resizeMode="cover" resizeMethod="resize" />
        ) : (
          <View style={styles.posterPlaceholder}>
            <FileVideo color={tokens.textMuted} size={22} />
          </View>
        )}
        {record.status !== "ready" ? (
          <View style={styles.posterStatus}>
            <Chip tone={record.status === "failed" ? "red" : "amber"}>
              {record.status === "failed" ? "Failed" : record.analysisJobId ? "Waiting for analysis" : record.status === "processing" ? "Processing" : "Queued"}
            </Chip>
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
    gap: 5,
    borderRadius: radius.pill,
    paddingHorizontal: 11
  },
  proBadgeFree: {
    backgroundColor: tokens.electric
  },
  proBadgeActive: {
    backgroundColor: tokens.graphite
  },
  settingsButton: {
    width: 40,
    height: 40,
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
  filterRow: {
    gap: spacing.sm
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
