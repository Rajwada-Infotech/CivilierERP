// Mobile form kit — single-column, tap-friendly, sticky submit bar. Used by every create / edit screen (Maintenance
// and CRM). Sentence-case labels over soft rounded fields, as the app's kit (screens/crm/ui.tsx). The styles are worked
// out at each draw, so a change of theme (light / dark, accent) shows at once.
import type { ReactNode } from "react";
import {
  View, Text, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { webGlassStyle } from "@/screens/crm/ui";

export function FieldLabel({ label, required }: { label: string; required?: boolean }) {
  const b = useBrand();
  return (
    <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.medium, marginBottom: 7 }}>
      {label}
      {required ? <Text style={{ color: b.danger }}> *</Text> : null}
    </Text>
  );
}

export function FieldError({ error }: { error?: string | null }) {
  const b = useBrand();
  if (!error) return null;
  return (
    <Text style={{ color: b.danger, fontSize: 12.5, fontFamily: fonts.body.regular, marginTop: 5 }}>{error}</Text>
  );
}

export function TextField({
  label, value, onChangeText, onBlur, placeholder, required, error, autoCapitalize, keyboardType, multiline, disabled,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  required?: boolean;
  error?: string | null;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  keyboardType?: "default" | "numeric" | "decimal-pad" | "email-address";
  multiline?: boolean;
  disabled?: boolean;
}) {
  const b = useBrand();
  return (
    <View style={{ marginBottom: 14 }}>
      <FieldLabel label={label} required={required} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onBlur={onBlur}
        placeholder={placeholder}
        placeholderTextColor={b.textFaint}
        autoCapitalize={autoCapitalize}
        keyboardType={keyboardType}
        multiline={multiline}
        editable={!disabled}
        style={[
          {
            borderWidth: 1,
            borderColor: b.isDark ? "rgba(255,255,255,0.11)" : b.border,
            borderTopColor: b.isDark ? "rgba(255,255,255,0.16)" : b.border,
            backgroundColor: b.isDark ? "rgba(255,255,255,0.055)" : b.surfaceCard,
            borderRadius: 15,
            paddingHorizontal: 14,
            minHeight: 48,
            color: b.textPrimary,
            fontSize: 15,
            fontFamily: fonts.body.regular,
          },
          multiline ? { minHeight: 96, paddingTop: 12, textAlignVertical: "top" } : { paddingVertical: 12 },
          error ? { borderColor: b.danger } : null,
          disabled ? { opacity: 0.5 } : null,
        ]}
      />
      <FieldError error={error} />
    </View>
  );
}

export function NumberField(props: Omit<Parameters<typeof TextField>[0], "keyboardType" | "autoCapitalize">) {
  return <TextField {...props} keyboardType="decimal-pad" autoCapitalize="none" />;
}

export function RemarksField(props: Omit<Parameters<typeof TextField>[0], "multiline">) {
  return <TextField {...props} multiline />;
}

export function FormSection({ title, children }: { title: string; children: ReactNode }) {
  const b = useBrand();
  return (
    <View style={{ marginBottom: 18 }}>
      <Text
        style={{
          color: b.textPrimary, fontSize: 17, fontFamily: fonts.heading.semibold,
          letterSpacing: -0.2, marginBottom: 12,
        }}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

export function FormScaffold({
  children, onSubmit, submitLabel = "Save", onCancel, cancelLabel = "Cancel", header, scrollRef, submitting, disabled, tone, toneInk = "#FFFFFF",
}: {
  /** Shown fixed above the scrolling form (a step strip, a summary). */
  header?: ReactNode;
  cancelLabel?: string;
  scrollRef?: React.RefObject<{ scrollTo: (o: { y: number; animated?: boolean }) => void } | null>;
  /** The submit key's colour and its text colour: the app's accent (Settings) unless a screen passes its own. */
  tone?: string;
  toneInk?: string;
  children: ReactNode;
  onSubmit: () => void;
  submitLabel?: string;
  onCancel: () => void;
  submitting?: boolean;
  disabled?: boolean;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const submitGrad: readonly [string, string, ...string[]] = tone ? [tone, tone] : b.accentGradient;
  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {header ? (
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>{header}</View>
      ) : null}
      <ScrollView
        ref={scrollRef as never}
        style={{ flex: 1, backgroundColor: "transparent" }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <View
        style={[{
          borderTopWidth: 1, borderTopColor: b.border, backgroundColor: b.chrome,
        }, webGlassStyle(24)]}
      >
        <View style={{
          width: "100%", maxWidth: 680, alignSelf: "center",
          flexDirection: "row", gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 10) + 6,
        }}>
          <Pressable
            onPress={submitting ? undefined : onCancel}
            style={{
              flex: 1, minHeight: 48, borderRadius: 15, borderWidth: 1, borderColor: b.border,
              backgroundColor: b.isDark ? "rgba(255,255,255,0.05)" : "#F1F5F9",
              alignItems: "center", justifyContent: "center",
            }}
          >
            <Text style={{ color: b.textPrimary, fontSize: 14, fontFamily: fonts.heading.semibold }}>{cancelLabel}</Text>
          </Pressable>
          <Pressable
            onPress={submitting || disabled ? undefined : onSubmit}
            style={{
              flex: 1.5, minHeight: 48, borderRadius: 15, overflow: "hidden",
              opacity: submitting || disabled ? 0.55 : 1,
            }}
          >
            <LinearGradient colors={submitGrad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 14 }}>
              {submitting ? (
                <ActivityIndicator color={toneInk} size="small" />
              ) : (
                <Text style={{ color: toneInk, fontSize: 14, fontFamily: fonts.heading.semibold }}>{submitLabel}</Text>
              )}
            </LinearGradient>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
