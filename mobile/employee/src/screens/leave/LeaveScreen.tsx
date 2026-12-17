// Leave: this year's balances, apply (the backend checks overlap, balance and dates), history with HR remarks,
// and withdraw while still Pending.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { DateBadge, dialog, EmptyState, ListRow, Progress } from "@/components/ui/Kit";
import { fonts } from "@/theme/fonts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plane, Plus } from "lucide-react-native";
import { api, type LeaveType } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { Chip } from "@/components/Chip";
import { DateField } from "@/components/DateField";
import { Body, Field, Input, Key, Notice, Panel, Seg, Skel, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { fmtDate, todayIst } from "@/utils/format";

const TYPES: LeaveType[] = ["Casual", "Sick", "Earned", "Comp Off", "Unpaid"];
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;

export default function LeaveScreen() {
  const qc = useQueryClient();
  const year = Number(todayIst().slice(0, 4));
  const bal = useQuery({ queryKey: ["leave-bal", year], queryFn: () => api.balances(year) });
  const list = useQuery({ queryKey: ["leaves"], queryFn: api.leaves });
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<LeaveType>("Casual");
  const [from, setFrom] = useState(todayIst());
  const [to, setTo] = useState(todayIst());
  const [reason, setReason] = useState("");
  const [halfDay, setHalfDay] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = () => { qc.invalidateQueries({ queryKey: ["leave-bal"] }); qc.invalidateQueries({ queryKey: ["leaves"] }); qc.invalidateQueries({ queryKey: ["month"] }); };
  const apply = useMutation({
    mutationFn: () => api.applyLeave({ LeaveType: type, FromDate: from, ToDate: halfDay ? from : to, Reason: reason.trim(), IsHalfDay: halfDay }),
    onSuccess: (r) => { setMsg({ ok: true, text: r.message }); setOpen(false); setReason(""); setHalfDay(false); refresh(); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
  });
  const withdraw = useMutation({ mutationFn: api.withdrawLeave, onSuccess: refresh, onError: (e: Error) => dialog.show("Couldn't withdraw", e.message) });
  const b = (t: LeaveType) => bal.data?.Balances.find((x) => x.LeaveType === t);
  const n = halfDay ? 0.5 : to >= from ? days(from, to) : 0;

  return (
    <Screen refreshing={bal.isRefetching || list.isRefetching} onRefresh={() => { bal.refetch(); list.refetch(); }}>
      {/* Balances: one card per paid type — days left large, a bar of what is used of the year's entitlement. */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
          <TitleText size={21}>Leave</TitleText>
          <Body size={12.5} color={S.graphite}>Balance · {year}</Body>
        </View>
        {bal.isError && <Notice>{(bal.error as Error).message}</Notice>}
        <View style={{ flexDirection: "row", gap: 10 }}>
          {(["Casual", "Sick", "Earned"] as LeaveType[]).map((t) => {
            const x = b(t); const left = x?.Balance ?? 0; const ent = x?.Entitled ?? 0;
            return (
              <View key={t} style={{ flex: 1, borderRadius: 22, backgroundColor: S.paper, padding: 14, gap: 8 }}>
                <Body size={12} color={S.graphite}>{t}</Body>
                {bal.isLoading ? <Skel h={26} w="50%" /> : (
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 26, color: left <= 0 ? S.red : S.ink, fontVariant: ["tabular-nums"] }}>
                    {left}<Text style={{ fontSize: 13, color: S.graphite }}>{ent ? ` / ${ent}` : ""}</Text>
                  </Text>
                )}
                <Progress value={ent ? (ent - Math.max(0, left)) / ent : 0} height={5} />
                <Body size={11} color={S.graphite}>{x?.Pending ? `${x.Pending} pending` : "days left"}</Body>
              </View>
            );
          })}
        </View>
        {(b("Unpaid")?.Used ?? 0) > 0 && <Body size={12} color={S.graphite}>Unpaid leave taken this year: {b("Unpaid")?.Used}</Body>}
        {(["Casual", "Sick", "Earned"] as LeaveType[]).filter((t) => (b(t)?.UnpaidOverBalance ?? 0) > 0).map((t) => (
          <Notice key={t}>{b(t)?.UnpaidOverBalance} {t} day(s) beyond balance — unpaid</Notice>
        ))}
      </View>

      {msg && <Notice tone={msg.ok ? "ink" : "red"}>{msg.text}</Notice>}

      {!open ? (
        <Key tone="ink" label="Apply for leave" icon={<Plus size={16} color={S.paper} />} onPress={() => { setOpen(true); setMsg(null); }} />
      ) : (
        <Panel title="Apply for leave">
          <Field label="Leave type">
            <Seg value={type} onChange={setType} options={TYPES.map((t) => ({ value: t, label: t }))} />
          </Field>
          {type !== "Unpaid" && <Body size={11.5} color={S.graphite}>{b(type)?.Balance ?? 0} day(s) of {type} leave left</Body>}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <DateField label="From" value={from} onChange={(v) => { setFrom(v); if (to < v) setTo(v); }} style={{ flex: 1 }} />
            {!halfDay && <DateField label="To" value={to} onChange={setTo} min={from} style={{ flex: 1 }} />}
          </View>
          <Field label="Duration">
            <Seg value={halfDay ? "half" : "full"} onChange={(v) => setHalfDay(v === "half")} options={[{ value: "full", label: "Full day(s)" }, { value: "half", label: "Half day" }]} />
          </Field>
          <Body size={12}>{halfDay ? "Half a day — two approved half days count as one full day" : n > 0 ? `${n} calendar day(s) — holidays / week offs inside are not charged unless sandwiched` : "To date is before From date"}</Body>
          <Field label="Reason" required>
            <Input value={reason} onChangeText={setReason} placeholder="Reason for the leave" maxLength={500} multiline style={{ minHeight: 70, textAlignVertical: "top" }} />
          </Field>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
            <Key tone="ink" label={apply.isPending ? "Submitting…" : "Submit"} disabled={apply.isPending || n <= 0 || !reason.trim()} onPress={() => apply.mutate()} style={{ flex: 1 }} />
          </View>
        </Panel>
      )}

      <Panel title="My applications">
        {list.isLoading ? <Skel h={60} /> : list.isError ? <Notice>{(list.error as Error).message}</Notice> : !list.data?.length ? (
          <EmptyState icon={<Plane size={22} color={S.graphite} />} title="No leave applied yet" hint="Your applications and HR's decision show up here." />
        ) : (
          list.data.map((l, i) => (
            <ListRow key={l.LeaveId} last={i === list.data!.length - 1} lead={<DateBadge date={l.FromDate} />}
              title={`${l.LeaveType} · ${l.IsHalfDay ? "half day" : `${Number(l.TotalDays)} day${Number(l.TotalDays) === 1 ? "" : "s"}`}`}
              sub={`${fmtDate(l.FromDate)}${l.ToDate !== l.FromDate ? ` – ${fmtDate(l.ToDate)}` : ""}`}
              extra={<>
                {l.Reason && <Body size={12} color={S.graphite}>{l.Reason}</Body>}
                {l.HrRemarks && <Body size={12} color={l.Status === "Rejected" ? S.red : S.ink2}>HR: {l.HrRemarks}</Body>}
                {l.Status === "Pending" && (
                  <Pressable hitSlop={8} onPress={() => dialog.show("Withdraw this application?", "It will be removed and the days go back to your balance.", [
                    { text: "Keep", style: "cancel" }, { text: "Withdraw", style: "destructive", onPress: () => withdraw.mutate(l.LeaveId) },
                  ])}>
                    <Body size={12.5} weight="semibold" color={S.red}>Withdraw</Body>
                  </Pressable>
                )}
              </>}
              trail={<Chip text={l.Status} />} />
          ))
        )}
      </Panel>
    </Screen>
  );
}
