import { AlertTriangle, Check, Lock, RefreshCcw, Repeat, Sparkles, Target, TrendingUp, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AiCoachLimitError } from "../hooks/useRiderLensMvp";
import {
  buildEvolutionRuns,
  evolutionCacheKey,
  JUMP_TYPE_LABELS,
  loadCachedEvolutionReport,
  saveCachedEvolutionReport
} from "../services/jumpCoach";
import { radius, spacing, tokens } from "../theme/tokens";
import type { EvolutionReport, JumpRecord } from "../types/domain";
import { AppText, Button, Card, Chip, DisplayText, NumberText } from "./ui";

const EVOLUTION_REFRESH_COOLDOWN_MS = 30_000;

type EvolutionModalProps = {
  visible: boolean;
  tag?: string;
  records: JumpRecord[];
  isPro: boolean;
  proAvailable: boolean;
  onFetchReport: (tag: string | undefined, records: JumpRecord[]) => Promise<EvolutionReport>;
  onRequestUpgrade: () => void;
  onClose: () => void;
  onDismiss?: () => void;
};

const TREND_META: Record<EvolutionReport["trend"], { label: string; tone: "green" | "cyan" | "amber" | "neutral" }> = {
  improving: { label: "Improving", tone: "green" },
  consistent: { label: "Consistent", tone: "cyan" },
  mixed: { label: "Mixed runs", tone: "amber" },
  needs_more_runs: { label: "Early trend", tone: "neutral" }
};

export function EvolutionModal({
  visible,
  tag,
  records,
  isPro,
  proAvailable,
  onFetchReport,
  onRequestUpgrade,
  onClose,
  onDismiss
}: EvolutionModalProps) {
  const [report, setReport] = useState<EvolutionReport | undefined>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [refreshCounter, setRefreshCounter] = useState(0);

  const cacheRef = useRef<Map<string, EvolutionReport>>(new Map());
  const lastRefreshAtRef = useRef<number>(0);
  const runs = useMemo(() => buildEvolutionRuns(records), [records]);
  const cacheKey = useMemo(() => evolutionCacheKey(records, tag), [records, tag]);
  const lockedForFree = proAvailable && !isPro;

  useEffect(() => {
    if (!visible || lockedForFree) return;
    if (runs.length < 2) {
      setReport(undefined);
      setError("Analyze at least 2 jumps with AI Coach in this filter to unlock your evolution report.");
      setLoading(false);
      return;
    }

    let active = true;
    async function loadReport() {
      if (refreshCounter === 0) {
        const memCached = cacheRef.current.get(cacheKey);
        if (memCached) {
          setReport(memCached);
          setError(undefined);
          setLoading(false);
          return;
        }
        const diskCached = await loadCachedEvolutionReport(cacheKey);
        if (!active) return;
        if (diskCached) {
          cacheRef.current.set(cacheKey, diskCached);
          setReport(diskCached);
          setError(undefined);
          setLoading(false);
          return;
        }
      }

      setLoading(true);
      setError(undefined);
      try {
        const loaded = await onFetchReport(tag, records);
        if (!active) return;
        lastRefreshAtRef.current = Date.now();
        cacheRef.current.set(cacheKey, loaded);
        void saveCachedEvolutionReport(cacheKey, loaded);
        setReport(loaded);
      } catch (err) {
        if (!active) return;
        if (err instanceof AiCoachLimitError && err.reason === "paywall_required") {
          onRequestUpgrade();
          return;
        }
        setError(err instanceof Error ? err.message : "Could not generate evolution report.");
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadReport();
    return () => {
      active = false;
    };
  }, [cacheKey, lockedForFree, onFetchReport, onRequestUpgrade, records, refreshCounter, runs.length, tag, visible]);

  function handleRefresh() {
    const waitMs = EVOLUTION_REFRESH_COOLDOWN_MS - (Date.now() - lastRefreshAtRef.current);
    if (waitMs > 0) {
      Alert.alert(
        "Report is up to date",
        `Wait ${Math.ceil(waitMs / 1000)}s before regenerating the same runs.`
      );
      return;
    }
    setRefreshCounter((v) => v + 1);
  }

  const trendMeta = report ? TREND_META[report.trend] : undefined;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      onDismiss={onDismiss}
    >
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            <DisplayText size={24}>EVOLUTION</DisplayText>
            <Chip tone={tag ? "dark" : "neutral"}>{tag ? `# ${tag}` : "All reviewed runs"}</Chip>
          </View>
          <View style={styles.headerActions}>
            {!lockedForFree && !loading && runs.length >= 2 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Refresh evolution report"
                onPress={handleRefresh}
                style={styles.iconBtn}
              >
                <RefreshCcw color={tokens.text} size={17} strokeWidth={2.3} />
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel="Close evolution" onPress={onClose} style={styles.iconBtn}>
              <X color={tokens.text} size={20} strokeWidth={2.4} />
            </Pressable>
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {lockedForFree ? (
            <>
              <Card style={styles.teaserCard}>
                <View style={styles.teaserHeader}>
                  <View style={styles.teaserIcon}>
                    <TrendingUp color={tokens.green} size={22} strokeWidth={2.4} />
                  </View>
                  <Chip tone="dark" icon={Sparkles}>
                    RiderLens Pro
                  </Chip>
                </View>
                <AppText weight="bold" size={18}>
                  See how your jumps evolve over time
                </AppText>
                <AppText color={tokens.textMuted} size={13} style={styles.bodyText}>
                  You already have {runs.length} AI-reviewed runs ready to synthesize chronologically — spot what improved,
                  catch repeating habits, and get one clear focus for your next session.
                </AppText>
                <Button icon={Lock} onPress={onRequestUpgrade}>
                  Unlock Evolution · 7 days free
                </Button>
                <AppText size={11} color={tokens.textMuted} style={styles.fairUseNote}>
                  Included with RiderLens Pro. AI features subject to fair use.
                </AppText>
              </Card>

              <Card style={styles.section}>
                <AppText size={11} weight="bold" color={tokens.textMuted}>
                  READY TO ANALYZE ({runs.length} RUNS)
                </AppText>
                <View style={styles.timelineList}>
                  {runs.map((run, idx) => (
                    <View key={`teaser-run-${idx}-${run.date}`} style={styles.timelineRow}>
                      <NumberText size={12} color={tokens.textMuted} style={styles.timelineDate}>
                        {run.date}
                      </NumberText>
                      <AppText size={12} weight="bold" style={styles.timelineType}>
                        {JUMP_TYPE_LABELS[run.jumpType]}
                      </AppText>
                    </View>
                  ))}
                </View>
              </Card>
            </>
          ) : loading ? (
            <Card style={styles.stateCard}>
              <ActivityIndicator color={tokens.green} size="large" />
              <AppText weight="bold" size={15}>
                Analyzing your progression…
              </AppText>
              <AppText color={tokens.textMuted} size={13}>
                Comparing {runs.length} reviewed runs chronologically.
              </AppText>
            </Card>
          ) : error ? (
            <Card style={styles.stateCard}>
              <AlertTriangle color={tokens.amber} size={26} />
              <AppText weight="bold" size={15}>
                Evolution unavailable
              </AppText>
              <AppText color={tokens.textMuted} size={13} style={styles.centeredText}>
                {error}
              </AppText>
              {runs.length >= 2 ? (
                <Button variant="secondary" onPress={() => setRefreshCounter((v) => v + 1)}>
                  Try again
                </Button>
              ) : null}
            </Card>
          ) : report ? (
            <>
              <Card style={styles.section}>
                <View style={styles.trendRow}>
                  {trendMeta ? (
                    <Chip tone={trendMeta.tone} icon={TrendingUp}>
                      {trendMeta.label}
                    </Chip>
                  ) : null}
                  <NumberText size={12} color={tokens.textMuted}>
                    {report.runCount} runs
                  </NumberText>
                </View>
                <AppText size={14} style={styles.bodyText}>
                  {report.summary}
                </AppText>
              </Card>

              {report.improved.length > 0 ? (
                <Card style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Sparkles color={tokens.green} size={15} strokeWidth={2.4} />
                    <AppText weight="bold" size={14}>
                      What improved
                    </AppText>
                  </View>
                  {report.improved.map((item, idx) => (
                    <View key={`imp-${idx}`} style={styles.bulletRow}>
                      <Check color={tokens.green} size={15} strokeWidth={2.8} />
                      <AppText size={13} style={styles.bulletText}>
                        {item}
                      </AppText>
                    </View>
                  ))}
                </Card>
              ) : null}

              {report.repeatingPattern ? (
                <Card style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <Repeat color={tokens.amber} size={15} strokeWidth={2.4} />
                    <AppText weight="bold" size={14}>
                      Pattern still repeating
                    </AppText>
                  </View>
                  <AppText size={13} color={tokens.textMuted} style={styles.bodyText}>
                    {report.repeatingPattern}
                  </AppText>
                </Card>
              ) : null}

              <Card style={styles.focusCard}>
                <View style={styles.sectionHeader}>
                  <Target color={tokens.graphite} size={16} strokeWidth={2.6} />
                  <AppText weight="bold" size={13} color={tokens.graphite}>
                    NEXT SESSION FOCUS
                  </AppText>
                </View>
                <AppText size={14} weight="semi" color={tokens.graphite} style={styles.bodyText}>
                  {report.nextSessionFocus}
                </AppText>
              </Card>

              <Card style={styles.section}>
                <AppText size={11} weight="bold" color={tokens.textMuted}>
                  RUNS INCLUDED (OLDEST → NEWEST)
                </AppText>
                <View style={styles.timelineList}>
                  {runs.map((run, idx) => (
                    <View key={`run-${idx}-${run.date}`} style={styles.timelineRow}>
                      <NumberText size={12} color={tokens.textMuted} style={styles.timelineDate}>
                        {run.date}
                      </NumberText>
                      <AppText size={12} weight="bold" style={styles.timelineType}>
                        {JUMP_TYPE_LABELS[run.jumpType]}
                      </AppText>
                    </View>
                  ))}
                </View>
              </Card>
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: tokens.background
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md
  },
  headerLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexWrap: "wrap"
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.surfaceMuted
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
    gap: spacing.md
  },
  teaserCard: {
    gap: spacing.md
  },
  teaserHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  teaserIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.electricSoft
  },
  fairUseNote: {
    textAlign: "center",
    lineHeight: 16
  },
  stateCard: {
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.xl
  },
  centeredText: {
    textAlign: "center",
    lineHeight: 19
  },
  section: {
    gap: spacing.sm
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  trendRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  bodyText: {
    lineHeight: 20
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs
  },
  bulletText: {
    flex: 1,
    lineHeight: 19
  },
  focusCard: {
    gap: spacing.xs,
    backgroundColor: tokens.electricSoft,
    borderColor: tokens.electric
  },
  timelineList: {
    marginBottom: -spacing.xs
  },
  timelineRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: tokens.border
  },
  timelineDate: {
    width: 96
  },
  timelineType: {
    flex: 1,
    textAlign: "right"
  }
});
