import { ArrowRight, Camera, Check, Film, ShieldCheck, Sparkles, Timer, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText, Button, Card, DisplayText } from "./ui";
import { radius, spacing, tokens } from "../theme/tokens";

type OnboardingModalProps = {
  visible: boolean;
  proAvailable: boolean;
  isPro: boolean;
  freeLimit: number;
  onCompleteFree: () => void;
  onCompleteWithTrial: () => void;
  onDismiss?: () => void;
};

const TOTAL_STEPS = 3;

export function OnboardingModal({
  visible,
  proAvailable,
  isPro,
  freeLimit,
  onCompleteFree,
  onCompleteWithTrial,
  onDismiss
}: OnboardingModalProps) {
  const [step, setStep] = useState(0);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (visible) setStep(0);
  }, [visible]);

  const showTrialOffer = proAvailable && !isPro;

  return (
    <Modal visible={visible} animationType="fade" presentationStyle="fullScreen" onRequestClose={onCompleteFree} onDismiss={onDismiss}>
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
        <View style={styles.topBar}>
          <View style={styles.progressRow} accessibilityLabel={`Step ${step + 1} of ${TOTAL_STEPS}`}>
            {Array.from({ length: TOTAL_STEPS }).map((_, index) => (
              <View
                key={`dot-${index}`}
                style={[
                  styles.progressSegment,
                  index <= step ? styles.progressSegmentActive : styles.progressSegmentIdle
                ]}
              />
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Skip onboarding"
            hitSlop={8}
            onPress={onCompleteFree}
            style={styles.skipButton}
          >
            <X color={tokens.textMuted} size={18} strokeWidth={2.4} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false} bounces={false}>
          {step === 0 ? (
            <View style={styles.stepContent}>
              <View style={styles.heroFrame}>
                <Image source={require("../../assets/onboarding-hero.jpg")} style={styles.heroImage} resizeMode="cover" />
              </View>

              <View style={styles.copyBlock}>
                <View style={styles.eyebrowPill}>
                  <Sparkles color={tokens.green} size={13} strokeWidth={2.4} />
                  <AppText weight="bold" size={12} color={tokens.green}>
                    MTB JUMP ANALYSIS
                  </AppText>
                </View>
                <DisplayText size={34} style={styles.headline}>
                  SEE YOUR RIDING, FRAME BY FRAME.
                </DisplayText>
                <AppText color={tokens.textMuted} size={15} style={styles.lead}>
                  Pick any short jump clip and RiderLens draws your body position across every frame so you can study
                  takeoff, air, and landing in slow motion.
                </AppText>
              </View>
            </View>
          ) : null}

          {step === 1 ? (
            <View style={styles.stepContent}>
              <View style={styles.copyBlock}>
                <View style={styles.eyebrowPill}>
                  <Camera color={tokens.green} size={13} strokeWidth={2.4} />
                  <AppText weight="bold" size={12} color={tokens.green}>
                    GET SHARP RESULTS
                  </AppText>
                </View>
                <DisplayText size={34} style={styles.headline}>
                  HOW TO FILM YOUR JUMP.
                </DisplayText>
                <AppText color={tokens.textMuted} size={15} style={styles.lead}>
                  Use your phone&apos;s normal camera app — your originals always stay safe in Photos.
                </AppText>
              </View>

              <View style={styles.tipsStack}>
                <TipRow
                  icon={Camera}
                  title="Film from the side"
                  body="Keep the whole rider and bike clearly visible from takeoff to landing."
                />
                <TipRow
                  icon={Timer}
                  title="Short clips, focused window"
                  body="Pick a clip under 30 seconds, then select up to 8 seconds around the jump."
                />
                <TipRow
                  icon={Film}
                  title="60 fps for crisp slow motion"
                  body="Higher frame rates make compression, extension, and landing posture easy to read."
                />
                <TipRow
                  icon={ShieldCheck}
                  title="Private on your phone"
                  body="No account required. Your riding library lives on your device and plays back offline."
                />
              </View>
            </View>
          ) : null}

          {step === 2 ? (
            <View style={styles.stepContent}>
              <View style={styles.heroFrameCompact}>
                <Image source={require("../../assets/onboarding-hero.jpg")} style={styles.heroImage} resizeMode="cover" />
              </View>

              <View style={styles.copyBlock}>
                <View style={styles.eyebrowPill}>
                  <Sparkles color={tokens.green} size={13} strokeWidth={2.4} />
                  <AppText weight="bold" size={12} color={tokens.green}>
                    READY TO RIDE
                  </AppText>
                </View>
                <DisplayText size={34} style={styles.headline}>
                  {showTrialOffer ? "ANALYZE EVERY RUN." : "YOUR FIRST JUMPS ARE READY."}
                </DisplayText>
                <AppText color={tokens.textMuted} size={15} style={styles.lead}>
                  {showTrialOffer
                    ? `Start with ${freeLimit} free analyses, or unlock unlimited runs with a 7-day free trial on RiderLens Pro.`
                    : `You have ${freeLimit} free analyses ready — credits only count when a rider is clearly detected.`}
                </AppText>
              </View>

              <Card style={styles.summaryCard}>
                <CheckRow text="Frame-by-frame skeleton breakdown up to 60 fps" />
                <CheckRow text="AI Jump Coach phase cues & progression with Evolution" />
                <CheckRow text="Compare runs side by side & share jumps via QR" />
                <CheckRow text="Credits only count when a rider is clearly detected" />
              </Card>
            </View>
          ) : null}
        </ScrollView>

        <View style={styles.footer}>
          {step < TOTAL_STEPS - 1 ? (
            <Button onPress={() => setStep((current) => current + 1)} icon={ArrowRight}>
              Continue
            </Button>
          ) : showTrialOffer ? (
            <>
              <Button onPress={onCompleteWithTrial} icon={Sparkles}>
                Start 7-day free trial
              </Button>
              <Button variant="secondary" onPress={onCompleteFree}>
                {`Continue with ${freeLimit} free analyses`}
              </Button>
              <AppText size={11} color={tokens.textMuted} style={styles.fairUseCaption}>
                AI features subject to fair use.
              </AppText>
            </>
          ) : (
            <Button onPress={onCompleteFree} icon={ArrowRight}>
              Start analyzing
            </Button>
          )}
        </View>
      </View>
    </Modal>
  );
}

function TipRow({
  icon: Icon,
  title,
  body
}: {
  icon: typeof Camera;
  title: string;
  body: string;
}) {
  return (
    <Card style={styles.tipCard}>
      <View style={styles.tipIcon}>
        <Icon color={tokens.green} size={18} strokeWidth={2.3} />
      </View>
      <View style={styles.tipText}>
        <AppText weight="bold" size={14}>
          {title}
        </AppText>
        <AppText color={tokens.textMuted} size={13} style={styles.tipBody}>
          {body}
        </AppText>
      </View>
    </Card>
  );
}

function CheckRow({ text }: { text: string }) {
  return (
    <View style={styles.checkRow}>
      <View style={styles.checkDot}>
        <Check color={tokens.graphite} size={12} strokeWidth={3} />
      </View>
      <AppText size={13} weight="semi" style={styles.checkText}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: tokens.background
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm
  },
  progressRow: {
    flex: 1,
    flexDirection: "row",
    gap: 6
  },
  progressSegment: {
    flex: 1,
    height: 4,
    borderRadius: radius.pill
  },
  progressSegmentActive: {
    backgroundColor: tokens.graphite
  },
  progressSegmentIdle: {
    backgroundColor: tokens.border
  },
  skipButton: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    backgroundColor: tokens.surfaceMuted
  },
  body: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg
  },
  stepContent: {
    gap: spacing.lg
  },
  heroFrame: {
    width: "100%",
    aspectRatio: 16 / 10,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: tokens.graphite
  },
  heroFrameCompact: {
    width: "100%",
    aspectRatio: 16 / 8.5,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: tokens.graphite
  },
  heroImage: {
    width: "100%",
    height: "100%"
  },
  copyBlock: {
    gap: spacing.sm
  },
  eyebrowPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: radius.pill,
    backgroundColor: tokens.electricSoft,
    paddingHorizontal: 10,
    paddingVertical: 5
  },
  headline: {
    lineHeight: 37
  },
  lead: {
    lineHeight: 22
  },
  tipsStack: {
    gap: spacing.sm
  },
  tipCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    padding: spacing.md
  },
  tipIcon: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.sm,
    backgroundColor: tokens.electricSoft
  },
  tipText: {
    flex: 1,
    gap: 2
  },
  tipBody: {
    lineHeight: 18
  },
  summaryCard: {
    gap: spacing.sm,
    padding: spacing.md
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm
  },
  checkDot: {
    width: 20,
    height: 20,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.electric
  },
  checkText: {
    flex: 1,
    lineHeight: 18
  },
  footer: {
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg
  },
  fairUseCaption: {
    textAlign: "center"
  }
});
