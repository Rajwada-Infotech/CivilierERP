// Generic bottom-sheet single-select list — RN has no reliable analogue for
// web's positioned dropdown (getBoundingClientRect + document click-outside),
// so every "choose one from a list" field in this app uses this instead.
// Mirrors mobile/'s finance/payment/OptionPicker.tsx.
import { useEffect, useMemo, useState } from "react";
import { View, Text, Modal, Pressable, ScrollView, TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Check, ChevronRight, Search, X } from "lucide-react-native";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { fonts } from "@/theme/fonts";

export interface PickerOption {
  key: string;
  label: string;
  sublabel?: string;
  disabled?: boolean;
}

export function PickerRow({
  label, value, sublabel, placeholder = "— Select —", onPress, disabled, required,
}: { label: string; value: string; sublabel?: string; placeholder?: string; onPress: () => void; disabled?: boolean; required?: boolean }) {
  const b = useBrand();
  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between",
        paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, marginBottom: 14,
        borderWidth: 1, borderColor: b.border, backgroundColor: b.surfaceCard, opacity: disabled ? 0.5 : 1,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.medium }}>
          {label}{required ? " *" : ""}
        </Text>
        <Text numberOfLines={1} style={{ color: value ? b.textPrimary : b.textFaint, fontSize: 15, fontFamily: fonts.body.medium, marginTop: 3 }}>
          {value || placeholder}
        </Text>
      </View>
      {sublabel && (
        <View style={{ paddingHorizontal: 9, paddingVertical: 3.5, borderRadius: 999, backgroundColor: b.accentSoft, marginRight: 8 }}>
          <Text style={{ color: b.accent, fontSize: 10.5, fontFamily: fonts.heading.semibold }}>{sublabel}</Text>
        </View>
      )}
      <ChevronRight size={17} color={b.textFaint} />
    </Pressable>
  );
}

export function OptionPickerModal({
  visible, title, options, selectedKey, onSelect, onClose, searchable, clearable, loading,
  query: controlledQuery, onQueryChange, searchPlaceholder,
}: {
  visible: boolean;
  title: string;
  options: PickerOption[];
  selectedKey?: string | null;
  onSelect: (key: string) => void;
  onClose: () => void;
  searchable?: boolean;
  clearable?: boolean;
  loading?: boolean;
  query?: string;
  onQueryChange?: (q: string) => void;
  searchPlaceholder?: string;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const serverDriven = onQueryChange !== undefined;
  const [localSearch, setLocalSearch] = useState("");
  // One picker often serves several fields (project, unit, plan…): start each opening with an empty search,
  // so text typed for one field never hides the next field's options.
  useEffect(() => { if (visible) setLocalSearch(""); }, [visible, title]);
  const search = serverDriven ? controlledQuery ?? "" : localSearch;
  const setSearch = serverDriven ? onQueryChange! : setLocalSearch;

  const filtered = useMemo(() => {
    if (serverDriven) return options;
    if (!search) return options;
    const q = search.toLowerCase();
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.sublabel?.toLowerCase().includes(q));
  }, [options, search, serverDriven]);


  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={visible} extraOffset={12} style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}>
        <Pressable
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={onClose}
        />
        <View
          style={{
            width: "100%", maxWidth: 680, maxHeight: "78%",
            ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
            overflow: "hidden",
          }}
        >
          <View style={{ alignItems: "center", paddingTop: 10 }}>
            <View style={{ width: 36, height: 3.5, borderRadius: 2, backgroundColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(60,60,67,0.28)" }} />
          </View>
          <View style={{
            flexDirection: "row", alignItems: "center", justifyContent: "space-between",
            paddingHorizontal: 18, paddingTop: 10, paddingBottom: 12,
            borderBottomWidth: 1, borderBottomColor: b.border,
          }}>
            <Text numberOfLines={1} style={{ flex: 1, color: b.textPrimary, fontSize: 16.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.3 }}>{title}</Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              style={{ width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: b.surfaceGlass }}
            >
              <X size={15} color={b.textSecondary} />
            </Pressable>
          </View>

          {searchable && (
            <View style={{
              marginHorizontal: 16, marginTop: 12, marginBottom: 4, flexDirection: "row", alignItems: "center", gap: 9,
              paddingHorizontal: 13, height: 42, borderRadius: 14, borderWidth: 1, borderColor: b.border,
              backgroundColor: b.isDark ? "rgba(255,255,255,0.05)" : "#F2F2F7",
            }}>
              <Search size={15} color={b.textSecondary} />
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder={searchPlaceholder || "Search…"}
                placeholderTextColor={b.textFaint}
                style={{ flex: 1, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 14, paddingVertical: 0 }}
              />
              {search ? (
                <Pressable onPress={() => setSearch("")} hitSlop={8}>
                  <X size={14} color={b.textSecondary} />
                </Pressable>
              ) : null}
            </View>
          )}

          <KeyboardScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 18, gap: 4 }}>
            {clearable && (
              <Pressable
                onPress={() => onSelect("")}
                style={{
                  flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                  paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14,
                  backgroundColor: !selectedKey ? b.surfaceGlass : "transparent",
                }}
              >
                <Text style={{ color: b.textSecondary, fontSize: 14, fontFamily: fonts.body.medium }}>None</Text>
                {!selectedKey && <Check size={16} color={b.accent} />}
              </Pressable>
            )}
            {loading ? (
              <Text style={{ color: b.textSecondary, fontSize: 13, textAlign: "center", paddingVertical: 24 }}>Loading…</Text>
            ) : filtered.length === 0 ? (
              <Text style={{ color: b.textSecondary, fontSize: 13, textAlign: "center", paddingVertical: 24 }}>No matches.</Text>
            ) : (
              filtered.map((o) => {
                const selected = selectedKey === o.key;
                return (
                  <Pressable
                    key={o.key}
                    onPress={() => !o.disabled && onSelect(o.key)}
                    disabled={o.disabled}
                    style={{
                      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                      paddingHorizontal: 14, paddingVertical: 12, borderRadius: 14,
                      backgroundColor: selected ? b.accentSoft : "transparent",
                      opacity: o.disabled ? 0.4 : 1,
                    }}
                  >
                    <View style={{ flex: 1, marginRight: 10 }}>
                      <Text numberOfLines={1} style={{ color: b.textPrimary, fontSize: 15, fontFamily: selected ? fonts.heading.semibold : fonts.body.medium }}>{o.label}</Text>
                      {!!o.sublabel && <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12.5, marginTop: 2 }}>{o.sublabel}</Text>}
                    </View>
                    {selected ? (
                      <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                        <Check size={12} color="#FFFFFF" strokeWidth={3} />
                      </View>
                    ) : null}
                  </Pressable>
                );
              })
            )}
          </KeyboardScrollView>
        </View>
      </KeyboardAvoid>
    </Modal>
  );
}
