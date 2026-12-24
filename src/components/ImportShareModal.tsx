import { AlertTriangle, Check, Download, Sparkles, Tag, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { fetchSharedJumpManifest, type SharedJumpManifest } from "../services/sharedImport";
import { radius, spacing, tokens } from "../theme/tokens";
import type { JumpRecord } from "../types/domain";
import { AppText, Button, Card, Chip, DisplayText, NumberText } from "./ui";

type ImportShareModalProps = {
  shareId?: string;
  existingRecord?: JumpRecord;
  onImport: (manifest: SharedJumpManifest, optionalTag?: string) => Promise<JumpRecord>;
  onOpenExisting?: (recordId: string) => void;
  onClose: () => void;
};

export function ImportShareModal({
  shareId,
  existingRecord,
  onImport,
  onOpenExisting,
  onClose
}: ImportShareModalProps) {
  const [manifest, setManifest] = useState<SharedJumpManifest | undefined>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [tagDraft, setTagDraft] = useState("");
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (!shareId) {
      setManifest(undefined);
      setError(undefined);
      setLoading(false);
      setSaving(false);
      return;
    }
    let active = true;
    setLoading(true);
    setError(undefined);
    setManifest(undefined);
    void fetchSharedJumpManifest(shareId)
      .then((loaded) => {
        if (!active) return;
        setManifest(loaded);
        setTagDraft(loaded.sharedByName ?? "");
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Could not load this shared jump.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shareId, retryToken]);

  async function handleAccept() {
    if (!manifest || saving) return;
    setSaving(true);
    try {
      const saved = await onImport(manifest, tagDraft.trim() || undefined);
      onClose();
      onOpenExisting?.(saved.id);
    } catch (err) {
      Alert.alert(
        "Couldn't save jump",
        err instanceof Error ? err.message : "Check your connection and try again."
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={Boolean(shareId)} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <DisplayText size={24}>SHARED JUMP</DisplayText>
          <Pressable accessibilityRole="button" accessibilityLabel="Close shared jump" onPress={onClose} style={styles.closeBtn}>
            <X color={tokens.text} size={20} strokeWidth={2.4} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {loading ? (
            <Card style={styles.stateCard}>
              <ActivityIndicator color={tokens.green} size="large" />
              <AppText weight="bold" size={15}>
                Loading shared jump…
              </AppText>
              <AppText color={tokens.textMuted} size={13}>
                Fetching preview from RiderLens.
              </AppText>
            </Card>
          ) : error ? (
            <Card style={styles.stateCard}>
              <AlertTriangle color={tokens.amber} size={28} />
              <AppText weight="bold" size={16}>
                Could not open jump
              </AppText>
              <AppText color={tokens.textMuted} size={13} style={styles.centeredText}>
                {error}
              </AppText>
              <View style={styles.errorActions}>
                <Button variant="secondary" onPress={() => setRetryToken((value) => value + 1)}>
                  Try again
                </Button>
                <Button variant="secondary" onPress={onClose}>
                  Close
                </Button>
              </View>
            </Card>
          ) : manifest ? (
            <>
              <Card style={styles.previewCard}>
                <View style={styles.posterWrap}>
                  <Image source={{ uri: manifest.urls.poster }} style={styles.posterImage} resizeMode="cover" />
                  <View style={styles.durationBadge}>
                    <NumberText size={11} weight="bold" color={tokens.surface}>
                      {manifest.durationSeconds.toFixed(1)}s
                    </NumberText>
                  </View>
                </View>

                <View style={styles.previewMeta}>
                  <View style={styles.chipRow}>
                    <Chip tone="green" icon={Sparkles}>
                      Free · No credit used
                    </Chip>
                    {manifest.urls.detail ? <Chip tone="cyan">Skeleton + frames</Chip> : null}
                  </View>
                  <AppText weight="bold" size={18}>
                    {manifest.sharedByName ? `${manifest.sharedByName} shared a jump` : "A friend shared a jump"}
                  </AppText>
                  <AppText color={tokens.textMuted} size={13} style={styles.previewNote}>
                    Save an offline copy into your library to scrub frame by frame or compare side by side with your own runs.
                  </AppText>
                </View>
              </Card>

              {existingRecord ? (
                <Card style={styles.alreadySavedCard}>
                  <View style={styles.alreadySavedRow}>
                    <Check color={tokens.green} size={18} strokeWidth={2.6} />
                    <AppText weight="bold" size={14}>
                      Already in your library
                    </AppText>
                  </View>
                  <Button
                    onPress={() => {
                      onClose();
                      onOpenExisting?.(existingRecord.id);
                    }}
                  >
                    Open saved jump
                  </Button>
                </Card>
              ) : (
                <>
                  <Card style={styles.tagCard}>
                    <View style={styles.tagHeader}>
                      <Tag color={tokens.green} size={15} strokeWidth={2.3} />
                      <AppText weight="bold" size={13}>
                        Tag on save (optional)
                      </AppText>
                    </View>
                    <TextInput
                      value={tagDraft}
                      onChangeText={setTagDraft}
                      placeholder="e.g. Friend's name or trail spot"
                      placeholderTextColor={tokens.textMuted}
                      autoCapitalize="words"
                      style={styles.tagInput}
                    />
                  </Card>

                  <View style={styles.footerActions}>
                    <Button icon={saving ? undefined : Download} disabled={saving} onPress={() => void handleAccept()}>
                      {saving ? "Saving to library…" : "Accept & Save to library"}
                    </Button>
                    <Button variant="secondary" disabled={saving} onPress={onClose}>
                      Cancel
                    </Button>
                  </View>
                </>
              )}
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
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
    gap: spacing.lg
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
  errorActions: {
    width: "100%",
    gap: spacing.sm,
    marginTop: spacing.xs
  },
  previewCard: {
    padding: 0,
    overflow: "hidden"
  },
  posterWrap: {
    width: "100%",
    aspectRatio: 16 / 10,
    backgroundColor: tokens.graphite
  },
  posterImage: {
    width: "100%",
    height: "100%"
  },
  durationBadge: {
    position: "absolute",
    right: 10,
    bottom: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.sm,
    backgroundColor: "rgba(16,20,17,0.78)"
  },
  previewMeta: {
    padding: spacing.lg,
    gap: spacing.sm
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs
  },
  previewNote: {
    lineHeight: 19
  },
  alreadySavedCard: {
    gap: spacing.md
  },
  alreadySavedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  tagCard: {
    gap: spacing.sm
  },
  tagHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs
  },
  tagInput: {
    minHeight: 42,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: tokens.border,
    backgroundColor: tokens.surface,
    paddingHorizontal: spacing.md,
    fontFamily: tokens.fontUi,
    fontSize: 15,
    color: tokens.text
  },
  footerActions: {
    gap: spacing.sm
  }
});
