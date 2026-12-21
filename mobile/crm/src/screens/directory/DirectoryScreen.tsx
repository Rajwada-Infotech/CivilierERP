// Customer Directory — read-only list (creation/edit stays on web, same
// rule as every other master in this app). Server-side search via the
// existing getMaintenanceDirectory(search) param, debounced. Row layout
// mirrors the web app's own telephone-directory style
// (src/pages/maintenance/MaintenanceDirectory.tsx): initials avatar, name,
// phone/unit/project meta, booking no + date, tap through to a profile.
// The header block in the app's hero colours and accent, as every Maintenance page.
import { useEffect, useMemo, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { ChevronRight, Phone, Home, Building2, Users } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { DataList } from "@/components/list/DataList";
import { getMaintenanceDirectory, type MaintenanceDirectoryRow } from "@/api/maintenanceApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { AccentAvatar, DOMAIN_TONE, Figure, HeroSurface, Pill, SearchField, useCardStyle, useOnHero } from "@/screens/crm/ui";

function initialOf(name: string | null | undefined): string {
  return (name || "?").trim().split(/\s+/).map((p) => p[0]).join("").toUpperCase().slice(0, 2) || "?";
}

export default function DirectoryScreen() {
  const b = useBrand();
  const onHero = useOnHero();
  const card = useCardStyle();
  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const query = useQuery({
    queryKey: ["maint-directory", debounced],
    queryFn: () => getMaintenanceDirectory(debounced || undefined),
  });

  const allQuery = useQuery({
    queryKey: ["maint-directory-all"],
    queryFn: () => getMaintenanceDirectory(),
    staleTime: 5 * 60 * 1000,
  });
  const stats = useMemo(() => {
    const rows = allQuery.data ?? [];
    const units = new Set(rows.filter((r) => r.UnitNo).map((r) => `${r.BlockName ?? ""}/${r.UnitNo}`));
    const projects = new Set(rows.filter((r) => r.ProjectName).map((r) => r.ProjectName));
    return { total: rows.length, units: units.size, projects: projects.size };
  }, [allQuery.data]);

  return (
    <DataList<MaintenanceDirectoryRow>
      query={query}
      keyOf={(c) => String(c.Id)}
      emptyText={debounced ? "No customers match your search." : "No customers on file yet."}
      header={
        <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 12 }}>
          <HeroSurface padding={18}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: onHero.secondary }}>Resident directory</Text>
                <Text style={{ fontSize: 30, fontFamily: fonts.heading.semibold, color: onHero.primary, letterSpacing: -0.6, fontVariant: ["tabular-nums"] }}>
                  {stats.total}
                </Text>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: onHero.secondary }}>
                  Confirmed customers on file
                </Text>
              </View>
              <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: onHero.glass, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: b.border }}>
                <Users size={22} color={onHero.primary} />
              </View>
            </View>
          </HeroSurface>

          <View style={{ flexDirection: "row", gap: 10 }}>
            <Figure label="Units occupied" value={String(stats.units)} tone={DOMAIN_TONE.sales} />
            <Figure label="Projects" value={String(stats.projects)} tone={DOMAIN_TONE.finance} />
          </View>

          <SearchField
            value={search}
            onChangeText={setSearch}
            placeholder="Search name, mobile, unit…"
            onClear={search ? () => setSearch("") : undefined}
          />
        </View>
      }
      renderCard={(c) => (
        <Pressable
          onPress={() => navigation.navigate("CustomerProfile", { bookingId: c.Id, customerName: c.CustomerName })}
          style={({ pressed }) => [card, {
            flexDirection: "row", alignItems: "center", gap: 14,
            paddingVertical: 14, paddingHorizontal: 16, marginBottom: 10,
            opacity: pressed ? 0.78 : 1,
          }]}
        >
          <AccentAvatar text={initialOf(c.CustomerName)} size={44} />

          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text numberOfLines={1} style={{ color: b.textPrimary, fontSize: 15, fontFamily: fonts.heading.semibold }}>
              {c.CustomerName || "Unnamed Customer"}
            </Text>

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              {(c.UnitNo || c.BlockName) && (
                <Pill label={[c.BlockName, c.UnitNo].filter(Boolean).join(" / ")} tone={b.accent} />
              )}
              {c.ProjectName && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Building2 size={11} color={b.textSecondary} />
                  <Text numberOfLines={1} style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.body.regular, maxWidth: 160 }}>
                    {c.ProjectName}
                  </Text>
                </View>
              )}
            </View>

            {c.ContactNumber && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Phone size={11} color={b.textSecondary} />
                <Text style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.body.regular, fontVariant: ["tabular-nums"] }}>
                  {c.ContactNumber}
                </Text>
              </View>
            )}
          </View>

          <ChevronRight size={17} color={b.textFaint} />
        </Pressable>
      )}
    />
  );
}
