// A status as a soft pill (dot + text on a tint), tone taken from the status word unless given.
import { Pill } from "@/components/ui/Kit";
import { toneOf } from "./Screen";

export function Chip({ text, tone }: { text: string; tone?: "ok" | "warn" | "bad" | "info" }) {
  return <Pill text={text} tone={tone ?? toneOf(text)} />;
}
