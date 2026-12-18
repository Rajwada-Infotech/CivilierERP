// The lab's reports on a GRN line ticked Lab tested: photos or PDFs. Files are uploaded as they are picked; the line
// keeps the list (labTestDocs) and it is saved with the GRN.
import { useRef } from "react";
import { Loader2, Upload } from "lucide-react";
import { AttachmentThumb } from "../vehicleInOut/config";
import type { GRNLabTestDoc } from "@/api/grnApi";

export function LabTestDocs({ docs, itemName, uploading, onAdd, onRemove }: {
  docs: GRNLabTestDoc[];
  itemName?: string;
  uploading: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (id: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={uploading}
        onClick={() => input.current?.click()}
        aria-label={`Upload lab report${itemName ? ` for ${itemName}` : ""}`}
        className="inline-flex h-8 items-center gap-1.5 border border-foreground/40 bg-card px-3 text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground transition-colors hover:border-foreground disabled:opacity-50"
      >
        {uploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
        {uploading ? "Uploading…" : "Upload report"}
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) onAdd(files);
        }}
      />
      {docs.map((d) => <AttachmentThumb key={d.id} attachment={d} onRemove={() => onRemove(d.id)} />)}
      {!docs.length && !uploading && <span className="text-[0.6875rem] text-muted-foreground">Images or PDF, up to 20 MB each</span>}
    </div>
  );
}
