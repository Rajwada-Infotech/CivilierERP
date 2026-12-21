// The working form's parts on the drawing sheet, shared by the New / Edit forms (Contract, Invoice, …): text and date
// fields, a picker that looks like a field, and the list picker it opens — a paper panel up from the bottom under an
// ink rule, with a search box and ruled options (a tick for one, a box for several).
import { useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronDown, X } from "lucide-react-native";
import { sheet as S, material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { fonts } from "@/theme/fonts";
import { Body, Field, Input, Press, SearchBox } from "./Sheet";

type Width = `${number}%`;

/** A text field: capital label, square input (several lines when `multiline`). */
export function TextField({
  label, value, onChangeText, placeholder, keyboardType, multiline, width,
}: {
  label: string; value: string; onChangeText: (v: string) => void; placeholder?: string; keyboardType?: "default" | "numeric"; multiline?: boolean; width?: Width;
}) {
  return (
    <Field label={label} style={{ marginBottom: 14, width }}>
      <Input
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        keyboardType={keyboardType}
        multiline={multiline}
        numberOfLines={multiline ? 3 : 1}
        style={multiline ? { minHeight: 76, paddingVertical: 10, textAlignVertical: "top" } : undefined}
      />
    </Field>
  );
}

/** A date typed as YYYY-MM-DD, half a row wide unless told otherwise. */
export function DateField({ label, value, onChangeText, width = "48%" }: { label: string; value: string; onChangeText: (v: string) => void; width?: Width }) {
  return (
    <Field label={label} style={{ width, marginBottom: 14 }}>
      <Input value={value} onChangeText={onChangeText} placeholder="YYYY-MM-DD" />
    </Field>
  );
}

/** A picker that looks like a field and opens a list. Half a row wide; `wide` (or a `width`) for more. */
export function PickerField({
  label, value, placeholder, onPress, disabled, wide, width,
}: {
  label: string; value: string; placeholder: string; onPress: () => void; disabled?: boolean; wide?: boolean; width?: Width;
}) {
  return (
    <Field label={label} style={{ width: width ?? (wide ? "100%" : "48%"), marginBottom: 14, opacity: disabled ? 0.5 : 1 }}>
      <Press
        onPress={disabled ? undefined : onPress}
        style={(pressed) => ({ minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: S.rule, backgroundColor: pressed ? S.blueWash : S.paper })}
      >
        <Text numberOfLines={1} style={{ color: value ? S.ink : S.faint, fontSize: 14, fontFamily: fonts.body.regular, flexShrink: 1 }}>{value || placeholder}</Text>
        <ChevronDown size={13} color={S.graphite} />
      </Press>
    </Field>
  );
}

/** The list picker's frame: centered maxWidth 680 Apple frosted sheet over blurred backdrop. */
export function SheetPicker({
  visible, title, note, onClose, children, footer,
}: {
  visible: boolean; title: string; note?: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={visible} extraOffset={12} style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}>
        <Pressable
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={onClose}
        />
        <View
          style={{
            width: "100%", maxWidth: 680, maxHeight: "80%",
            ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
            overflow: "hidden",
          }}
        >
          <View style={{ alignItems: "center", paddingTop: 10 }}>
            <View style={{ width: 36, height: 3.5, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(60,60,67,0.28)" }} />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: b.border }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 16.5, color: b.textPrimary, letterSpacing: -0.3 }}>{title}</Text>
              {!!note && <Body size={12} color={b.textSecondary}>{note}</Body>}
            </View>
            <Press onPress={onClose}
              style={() => ({ width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: b.surfaceGlass })}>
              <X size={15} color={b.textSecondary} />
            </Press>
          </View>
          <KeyboardScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 12) + 8 }}>{children}</KeyboardScrollView>
          {footer}
        </View>
      </KeyboardAvoid>
    </Modal>
  );
}

/** One option: an inset row, the chosen one marked — a gradient checkmark badge, or (with `check`) a rounded checkbox. */
export function OptionRow({
  label, sub, selected, onPress, check, disabled,
}: {
  label: string; sub?: string; selected?: boolean; onPress: () => void; check?: boolean; disabled?: boolean;
}) {
  const b = useBrand();
  return (
    <Press
      onPress={onPress}
      disabled={disabled}
      style={(pressed) => ({
        flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 12, marginTop: 4,
        paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14,
        opacity: disabled ? 0.35 : 1,
        backgroundColor: pressed || selected ? b.accentSoft : "transparent",
      })}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: b.textPrimary, fontSize: 14.5, fontFamily: selected ? fonts.heading.semibold : fonts.body.medium }}>{label}</Text>
        {!!sub && <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.body.regular, marginTop: 2 }}>{sub}</Text>}
      </View>
      {check ? (
        <View style={{ width: 20, height: 20, borderRadius: 7, borderWidth: 1.5, borderColor: selected ? b.accent : b.border, backgroundColor: selected ? b.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
          {selected && <Check size={12} color="#FFFFFF" strokeWidth={3} />}
        </View>
      ) : selected ? (
        <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
          <Check size={12} color="#FFFFFF" strokeWidth={3} />
        </View>
      ) : null}
    </Press>
  );
}

/** Pick one from a list, with a search box. */
export function OptionSheet({
  visible, title, options, onSelect, onClose,
}: {
  visible: boolean; title: string; options: Array<{ id: string | number; label: string; sub?: string }>; onSelect: (id: string) => void; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const filtered = options.filter((o) => `${o.label} ${o.sub ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <SheetPicker visible={visible} title={title} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6 }}>
        <SearchBox value={q} onChange={setQ} placeholder="Search…" />
      </View>
      <KeyboardScrollView contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        {filtered.length === 0 ? (
          <Body color={S.graphite} style={{ textAlign: "center", paddingVertical: 28 }}>No matches found</Body>
        ) : (
          filtered.map((o, i) => <OptionRow key={`${o.id}-${i}`} label={o.label} sub={o.sub} onPress={() => onSelect(String(o.id))} />)
        )}
      </KeyboardScrollView>
    </SheetPicker>
  );
}
