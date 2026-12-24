import * as Clipboard from "expo-clipboard";
import { Check, Copy, Link2, QrCode, Share2, ShieldCheck, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, Share, StyleSheet, Switch, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { radius, spacing, tokens } from "../theme/tokens";
import type { JumpRecord } from "../types/domain";
import { QrCodeSvg } from "./QrCodeSvg";
import { AppText, Button, Card, DisplayText } from "./ui";

type ShareJumpModalProps = {
  visible: boolean;
  /** Render as an in-sheet overlay to avoid stacking a second native Modal on iOS. */
  inline?: boolean;
  record?: JumpRecord;
  profileName?: string;
  onPublishShare: (record: JumpRecord, includeName: boolean) => Promise<string | undefined>;
  onClose: () => void;
};

export function ShareJumpModal({
  visible,
  inline = false,
  record,
  profileName,
  onPublishShare,
  onClose
}: ShareJumpModalProps) {
  const [includeName, setIncludeName] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [copied, setCopied] = useState(false);

  const savedName = profileName?.trim();
  const shareUrl = record?.shareUrl;

  useEffect(() => {
    if (visible) {
      setIncludeName(false);
      setCopied(false);
    }
  }, [visible, record?.id]);

  if (!record || (inline && !visible)) return null;

  async function handlePublish() {
    if (!record || publishing) return;
    setPublishing(true);
    try {
      await onPublishShare(record, Boolean(savedName && includeName));
    } catch (error) {
      Alert.alert(
        "Couldn't create share link",
        error instanceof Error ? error.message : "Check your connection and try again."
      );
    } finally {
      setPublishing(false);
    }
  }

  async function handleSystemShare() {
    if (!shareUrl) return;
    try {
      await Share.share({ message: `Check out this jump on RiderLens: ${shareUrl}` });
    } catch {
      // Ignore cancelled share sheets.
    }
  }

  async function handleCopy() {
    if (!shareUrl) return;
    try {
      await Clipboard.setStringAsync(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      Alert.alert("Could not copy link");
    }
  }

  const body = (
    <SafeAreaView style={styles.root} edges={inline ? ["bottom"] : ["top", "bottom"]}>
        <View style={styles.header}>
          <DisplayText size={24}>SHARE JUMP</DisplayText>
          <Pressable accessibilityRole="button" accessibilityLabel="Close share sheet" onPress={onClose} style={styles.closeBtn}>
            <X color={tokens.text} size={20} strokeWidth={2.4} />
          </Pressable>
        </View>

        <View style={styles.content}>
          {shareUrl ? (
            <>
              <Card style={styles.qrCard}>
                <View style={styles.qrFrame}>
                  <QrCodeSvg value={shareUrl} size={216} />
                </View>
                <View style={styles.qrCaption}>
                  <QrCode color={tokens.green} size={15} strokeWidth={2.4} />
                  <AppText weight="bold" size={14}>
                    Scan with a friend&apos;s camera
                  </AppText>
                </View>
                <AppText color={tokens.textMuted} size={13} style={styles.centeredNote}>
                  Your friend can watch frame by frame and save a free copy into their RiderLens library — no credits used.
                </AppText>
              </Card>

              <View style={styles.shareActions}>
                <Button icon={Share2} onPress={() => void handleSystemShare()}>
                  Share link
                </Button>
                <Button variant="secondary" icon={copied ? Check : Copy} onPress={() => void handleCopy()}>
                  {copied ? "Link copied" : "Copy link"}
                </Button>
              </View>
            </>
          ) : (
            <>
              <Card style={styles.confirmCard}>
                <View style={styles.confirmIcon}>
                  <Link2 color={tokens.green} size={22} strokeWidth={2.4} />
                </View>
                <AppText weight="bold" size={17}>
                  Create a share link &amp; QR code?
                </AppText>
                <AppText color={tokens.textMuted} size={13} style={styles.confirmNote}>
                  Anyone with the link or QR can view this jump on s.riderlens.app and save a free copy into their RiderLens app.
                </AppText>

                {savedName ? (
                  <View style={styles.nameToggleRow}>
                    <View style={styles.nameToggleCopy}>
                      <AppText weight="semi" size={14}>
                        Include my name ({savedName})
                      </AppText>
                      <AppText color={tokens.textMuted} size={12}>
                        Off by default. Shows &ldquo;Shared by {savedName}&rdquo; on the link.
                      </AppText>
                    </View>
                    <Switch
                      value={includeName}
                      onValueChange={setIncludeName}
                      trackColor={{ false: tokens.border, true: tokens.electric }}
                      thumbColor={tokens.graphite}
                    />
                  </View>
                ) : null}

                <View style={styles.privacyRow}>
                  <ShieldCheck color={tokens.textMuted} size={15} strokeWidth={2.2} />
                  <AppText color={tokens.textMuted} size={12} style={styles.privacyText}>
                    Only jumps you explicitly share are uploaded to s.riderlens.app.
                  </AppText>
                </View>
              </Card>

              <Button onPress={() => void handlePublish()} disabled={publishing} icon={publishing ? undefined : QrCode}>
                {publishing ? "Creating link & QR…" : "Create link & QR"}
              </Button>
              {publishing ? (
                <View style={styles.publishingRow}>
                  <ActivityIndicator color={tokens.green} size="small" />
                  <AppText size={12} color={tokens.textMuted}>
                    Uploading clip &amp; skeleton frames…
                  </AppText>
                </View>
              ) : null}
            </>
          )}
        </View>
      </SafeAreaView>
  );

  if (inline) {
    return <View style={styles.inlineOverlay}>{body}</View>;
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {body}
    </Modal>
  );
}

const styles = StyleSheet.create({
  inlineOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: tokens.background,
    zIndex: 20
  },
  root: {
    flex: 1,
    backgroundColor: tokens.background
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.surfaceMuted
  },
  content: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    gap: spacing.lg
  },
  qrCard: {
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.xl
  },
  qrFrame: {
    padding: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: "#ffffff",
    borderWidth: 2,
    borderColor: tokens.graphite
  },
  qrCaption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  centeredNote: {
    textAlign: "center",
    lineHeight: 19
  },
  shareActions: {
    gap: spacing.sm
  },
  confirmCard: {
    gap: spacing.md
  },
  confirmIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.electricSoft
  },
  confirmNote: {
    lineHeight: 19
  },
  nameToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    borderTopWidth: 1,
    borderTopColor: tokens.border,
    paddingTop: spacing.md
  },
  nameToggleCopy: {
    flex: 1,
    gap: 2
  },
  privacyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: tokens.border,
    paddingTop: spacing.sm
  },
  privacyText: {
    flex: 1,
    lineHeight: 17
  },
  publishingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm
  }
});
