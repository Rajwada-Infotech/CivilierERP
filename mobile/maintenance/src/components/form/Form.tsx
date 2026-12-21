// Mobile form kit — single-column, tap-friendly, sticky submit bar using live dynamic theme tokens.
import type { ReactNode } from "react";
import {
  View, Text, TextInput, Pressable, ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

export function FieldLabel({ label, required }: { label: string; required?: boolean }) {
  const b = useBrand();
  return (
    <Text style={{
      color: b.textSecondary,
      fontSize: 10.5,
      fontFamily: fonts.body.medium,
      textTransform: "uppercase",
      letterSpacing: 0.4,
      marginBottom: 5,
    }}>
      {label}
      {required ? <Text style={{ color: b.danger }}> *</Text> : null}
    </Text>
  );
}

export function FieldError({ error }: { error?: string | null }) {
  const b = useBrand();
  if (!error) return null;
  return (
    <Text style={{ color: b.danger, fontSize: 10.5, fontFamily: fonts.body.regular, marginTop: 4 }}>{error}</Text>
  );
}

export function TextField({
  label, value, onChangeText, placeholder, required, error, autoCapitalize, keyboardType, multiline, disabled,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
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
        placeholder={placeholder}
        placeholderTextColor={b.textFaint}
        autoCapitalize={autoCapitalize}
        keyboardType={keyboardType}
        multiline={multiline}
        editable={!disabled}
        style={[
          {
            borderWidth: 1,
            borderColor: error ? b.danger : b.border,
            backgroundColor: b.surfaceGlass,
            borderRadius: 12,
            paddingHorizontal: 12,
            minHeight: 44,
            color: b.textPrimary,
            fontSize: 13.5,
            fontFamily: fonts.body.regular,
          },
          multiline ? { minHeight: 84, paddingTop: 10, textAlignVertical: "top" } : { paddingVertical: 10 },
          disabled ? { opacity: 0.5 } : null,
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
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
          color: b.textPrimary, fontSize: 11, fontFamily: fonts.heading.bold,
          letterSpacing: 1, textTransform: "uppercase", marginBottom: 12,
        }}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

export function FormScaffold({
  children, onSubmit, submitLabel = "Save", onCancel, submitting, disabled,
}: {
  children: ReactNode;
  onSubmit: () => void;
  submitLabel?: string;
  onCancel: () => void;
  submitting?: boolean;
  disabled?: boolean;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: b.surface }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      <View
        style={{
          flexDirection: "row", gap: 10, padding: 12, paddingBottom: insets.bottom + 12,
          borderTopWidth: 1, borderTopColor: b.border, backgroundColor: b.surface,
        }}
      >
        <Pressable
          onPress={submitting ? undefined : onCancel}
          style={{ flex: 1, paddingVertical: 13, borderRadius: 12, borderWidth: 1, borderColor: b.border, backgroundColor: b.surfaceGlass, alignItems: "center" }}
        >
          <Text style={{ color: b.textPrimary, fontSize: 13, fontFamily: fonts.heading.semibold }}>Cancel</Text>
        </Pressable>
        <Pressable
          onPress={submitting || disabled ? undefined : onSubmit}
          style={{
            flex: 1.5, paddingVertical: 13, borderRadius: 12, alignItems: "center",
            backgroundColor: b.accent, opacity: submitting || disabled ? 0.6 : 1,
          }}
        >
          {submitting ? (
            <ActivityIndicator color={b.accentInk} size="small" />
          ) : (
            <Text style={{ color: b.accentInk, fontSize: 13, fontFamily: fonts.heading.bold }}>{submitLabel}</Text>
          )}
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}
