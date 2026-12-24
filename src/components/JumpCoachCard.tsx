import { AlertTriangle, Check, Edit3, Lock, RefreshCcw, Sparkles, Target } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from "react-native";

import { AiCoachLimitError } from "../hooks/useRiderLensMvp";
import { CORRECTABLE_JUMP_TYPES, effectiveJumpType, JUMP_TYPE_LABELS } from "../services/jumpCoach";
import { radius, spacing, tokens } from "../theme/tokens";
import type { JumpCoachReview, JumpCoachType, JumpRecord } from "../types/domain";
import { AppText, Button, Card, Chip } from "./ui";

type JumpCoachCardProps = {
  record: JumpRecord;
  isPro?: boolean;
  proAvailable?: boolean;
  aiFreeRemaining?: number;
  aiCoachBusy?: boolean;
  onRequestReview: (
    recordId: string,
    userIntent?: JumpCoachType,
    options?: { isCorrection?: boolean }
  ) => Promise<JumpCoachReview>;
  onCorrectJumpType: (recordId: string, jumpType: JumpCoachType) => void;
  onRequestUpgrade?: () => void;
};

const PHASE_LABELS: Record<string, string> = {
  approach: "Approach",
  takeoff: "Takeoff",
  air: "Air",
  landing: "Landing",
  crash: "Impact"
};

export function JumpCoachCard({
  record,
  isPro = false,
  proAvailable = false,
  aiFreeRemaining = 3,
  aiCoachBusy = false,
  onRequestReview,
  onCorrectJumpType,
  onRequestUpgrade
}: JumpCoachCardProps) {
  const [loading, setLoading] = useState(false);
  const [editingType, setEditingType] = useState(false);

  const review = record.coachReview;
  const activeType = effectiveJumpType(record);
  const userCorrected = Boolean(record.userJumpType && review && record.userJumpType !== review.jumpType);
  const isFreePlan = proAvailable && !isPro;
  const freePostRebuildAvailable = isFreePlan && !review && Boolean(record.coachPostRebuildRefreshEligible);
  const freeCorrectionAvailable = isFreePlan && Boolean(review) && !record.coachCorrectionUsed;
  const freeNeedsUpgradeToStart = isFreePlan && !freePostRebuildAvailable && aiFreeRemaining <= 0;
  const freeNeedsUpgradeToReevaluate = isFreePlan && !freeCorrectionAvailable && aiFreeRemaining <= 0;

  async function runCoach(intent?: JumpCoachType, options?: { isCorrection?: boolean }) {
    if (loading || aiCoachBusy) return;
    if (!review && freeNeedsUpgradeToStart && onRequestUpgrade) {
      onRequestUpgrade();
      return;
    }
    if (options?.isCorrection && freeNeedsUpgradeToReevaluate && onRequestUpgrade) {
      onRequestUpgrade();
      return;
    }
    setLoading(true);
    try {
      await onRequestReview(record.id, intent, options);
      setEditingType(false);
    } catch (error) {
      if (error instanceof AiCoachLimitError && error.reason === "paywall_required" && onRequestUpgrade) {
        onRequestUpgrade();
        return;
      }
      Alert.alert(
        error instanceof AiCoachLimitError && error.reason === "fair_use_limit"
          ? "Monthly fair-use limit"
          : "AI Coach unavailable",
        error instanceof Error ? error.message : "Could not review this jump right now."
      );
    } finally {
      setLoading(false);
    }
  }

  if (!review) {
    return (
      <Card style={styles.card}>
        <View style={styles.headerRow}>
          <View style={styles.titleGroup}>
            <Sparkles color={tokens.green} size={16} strokeWidth={2.4} />
            <AppText weight="bold" size={14}>
              AI Jump Coach
            </AppText>
            <Chip tone="neutral">Beta</Chip>
          </View>
          {isFreePlan ? (
            <AppText size={11} weight="semi" color={freeNeedsUpgradeToStart ? tokens.amber : tokens.textMuted}>
              {freePostRebuildAvailable
                ? "Free refresh"
                : aiFreeRemaining === 1
                  ? "1 free left"
                  : `${aiFreeRemaining} free left`}
            </AppText>
          ) : null}
        </View>
        <AppText color={tokens.textMuted} size={13} style={styles.bodyText}>
          Identify the jump type, phase breakdown, and one practical cue for your next run.
        </AppText>
        <Button
          size="sm"
          icon={loading ? undefined : freeNeedsUpgradeToStart ? Lock : Sparkles}
          disabled={loading || aiCoachBusy}
          onPress={() => void runCoach(record.userJumpType)}
        >
          {loading
            ? "Analyzing jump…"
            : freeNeedsUpgradeToStart
              ? "Unlock AI Coach · 7 days free"
              : "Analyze with AI Coach"}
        </Button>
        {loading ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={tokens.green} size="small" />
            <AppText size={12} color={tokens.textMuted}>
              Reviewing frames at 10 fps…
            </AppText>
          </View>
        ) : (
          <AppText size={11} color={tokens.textMuted} style={styles.privacyNote}>
            Uploads a muted 10 fps clip for ephemeral AI review.
          </AppText>
        )}
      </Card>
    );
  }

  const typeTone = activeType === "crash" ? "red" : activeType === "no_jump" || activeType === "unclear" ? "amber" : "green";
  const confidenceTone = review.confidence === "high" ? "green" : review.confidence === "medium" ? "cyan" : "amber";

  return (
    <Card style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Sparkles color={tokens.green} size={16} strokeWidth={2.4} />
          <AppText weight="bold" size={14}>
            AI Jump Coach
          </AppText>
        </View>
        <View style={styles.headerActions}>
          {!isFreePlan ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Re-analyze with AI Coach"
              disabled={loading || aiCoachBusy}
              onPress={() => void runCoach(record.userJumpType)}
              style={styles.correctBtn}
            >
              <RefreshCcw color={tokens.textMuted} size={12} strokeWidth={2.4} />
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Correct jump type"
            onPress={() => setEditingType((current) => !current)}
            style={styles.correctBtn}
          >
            <Edit3 color={tokens.textMuted} size={12} strokeWidth={2.4} />
            <AppText size={11} weight="bold" color={tokens.textMuted}>
              {editingType ? "Done" : "Correct type"}
            </AppText>
          </Pressable>
        </View>
      </View>

      <View style={styles.chipRow}>
        {activeType ? <Chip tone={typeTone}>{JUMP_TYPE_LABELS[activeType]}</Chip> : null}
        <Chip tone={confidenceTone}>{`${review.confidence} confidence`}</Chip>
        {record.userJumpType ? <Chip tone="dark">Rider set</Chip> : null}
      </View>

      {editingType ? (
        <View style={styles.correctBox}>
          <AppText size={12} color={tokens.textMuted}>
            Was this a different maneuver? Pick the real intent:
          </AppText>
          <View style={styles.correctChips}>
            {CORRECTABLE_JUMP_TYPES.map((type) => {
              const selected = activeType === type;
              return (
                <Pressable
                  key={type}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => onCorrectJumpType(record.id, type)}
                  style={[styles.intentPill, selected && styles.intentPillActive]}
                >
                  <AppText size={12} weight="bold" color={selected ? tokens.electric : tokens.text}>
                    {JUMP_TYPE_LABELS[type]}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          {userCorrected && record.userJumpType ? (
            <Button
              size="sm"
              variant="secondary"
              icon={freeNeedsUpgradeToReevaluate ? Lock : RefreshCcw}
              disabled={loading || aiCoachBusy}
              onPress={() => void runCoach(record.userJumpType, { isCorrection: true })}
            >
              {loading
                ? "Re-evaluating…"
                : freeNeedsUpgradeToReevaluate
                  ? "Upgrade to re-evaluate"
                  : freeCorrectionAvailable
                    ? `Re-evaluate as ${JUMP_TYPE_LABELS[record.userJumpType]} (free)`
                    : `Re-evaluate as ${JUMP_TYPE_LABELS[record.userJumpType]}`}
            </Button>
          ) : null}
        </View>
      ) : null}

      {review.caveat || review.slowMotionSuspected ? (
        <View style={styles.caveatBox}>
          <AlertTriangle color={tokens.amber} size={14} strokeWidth={2.4} />
          <AppText size={12} color={tokens.textMuted} style={styles.caveatText}>
            {review.caveat ?? "Clip appears to be in slow motion — timing observations are qualitative."}
          </AppText>
        </View>
      ) : null}

      <AppText size={13} style={styles.bodyText}>
        {review.summary}
      </AppText>

      {review.phases.length > 0 ? (
        <View style={styles.phaseList}>
          {review.phases.map((item, idx) => (
            <View key={`${item.phase}-${idx}`} style={styles.phaseRow}>
              <AppText size={11} weight="bold" color={tokens.green} style={styles.phaseLabel}>
                {(PHASE_LABELS[item.phase] ?? item.phase).toUpperCase()}
              </AppText>
              <AppText size={13} color={tokens.textMuted} style={styles.phaseNote}>
                {item.note}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      {review.positives.length > 0 ? (
        <View style={styles.positivesBlock}>
          <AppText size={11} weight="bold" color={tokens.textMuted}>
            WHAT WORKED
          </AppText>
          {review.positives.map((item, idx) => (
            <View key={`pos-${idx}`} style={styles.positiveRow}>
              <Check color={tokens.green} size={14} strokeWidth={2.8} />
              <AppText size={13} style={styles.positiveText}>
                {item}
              </AppText>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.focusBox}>
        <View style={styles.focusHeader}>
          <Target color={tokens.graphite} size={14} strokeWidth={2.6} />
          <AppText size={11} weight="bold" color={tokens.graphite}>
            NEXT RUN FOCUS
          </AppText>
        </View>
        <AppText size={13} weight="semi" color={tokens.graphite} style={styles.focusText}>
          {review.nextFocus}
        </AppText>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm
  },
  titleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  correctBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: tokens.surfaceMuted
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs
  },
  correctBox: {
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: tokens.surfaceMuted
  },
  correctChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6
  },
  intentPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: tokens.border,
    backgroundColor: tokens.surface
  },
  intentPillActive: {
    backgroundColor: tokens.graphite,
    borderColor: tokens.graphite
  },
  caveatBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: tokens.amberSoft
  },
  caveatText: {
    flex: 1,
    lineHeight: 17
  },
  bodyText: {
    lineHeight: 19
  },
  privacyNote: {
    textAlign: "center",
    lineHeight: 15
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm
  },
  phaseList: {
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: tokens.border,
    paddingTop: spacing.sm
  },
  phaseRow: {
    gap: 2
  },
  phaseLabel: {
    letterSpacing: 0.4
  },
  phaseNote: {
    lineHeight: 18
  },
  positivesBlock: {
    gap: 6
  },
  positiveRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs
  },
  positiveText: {
    flex: 1,
    lineHeight: 18
  },
  focusBox: {
    gap: 4,
    padding: spacing.md,
    borderRadius: radius.sm,
    backgroundColor: tokens.electricSoft,
    borderWidth: 1,
    borderColor: tokens.electric
  },
  focusHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  focusText: {
    lineHeight: 19
  }
});
