// A live photo from the device camera: a preview, Capture, and Retake. There is no file or gallery picker — the
// picture can only be taken now, which is what a live photo means. Emits a JPEG data URI (scaled to `maxWidth`).
// The back camera is preferred (photos of the work); a laptop falls back to its front camera.
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RefreshCw } from "lucide-react";

const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed h-9 px-4";
const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;

export function LiveCamera({ value, onChange, maxWidth = 1280, quality = 0.75 }: {
  value: string | null;
  onChange: (photo: string | null) => void;
  maxWidth?: number;
  quality?: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [state, setState] = useState<"starting" | "ready" | "error">("starting");
  const [error, setError] = useState("");

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    setState("starting");
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("error");
      setError("The camera needs a secure (https) connection and a supported browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setState("ready");
    } catch (e) {
      setState("error");
      const name = (e as DOMException)?.name;
      setError(name === "NotAllowedError" ? "Camera access is blocked. Allow the camera for this site in your browser, then try again."
        : name === "NotFoundError" ? "No camera was found on this device." : "The camera could not be started.");
    }
  }, []);

  // The camera runs only while no photo is held.
  useEffect(() => {
    if (value) { stop(); return; }
    void start();
    return stop;
  }, [value, start, stop]);

  const capture = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
    onChange(canvas.toDataURL("image/jpeg", quality));
  };

  return (
    <div className="space-y-2">
      <div className="relative aspect-[4/3] bg-black overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
        {value ? (
          <img src={value} alt="Captured" className="w-full h-full object-cover" />
        ) : (
          <>
            <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
            {state !== "ready" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white">
                {state === "starting" ? "Starting the camera…" : error}
                {state === "error" && <button type="button" onClick={() => void start()} className="underline">Try again</button>}
              </div>
            )}
          </>
        )}
      </div>
      <div className="flex justify-end gap-2">
        {value ? (
          <button type="button" className={KEY_LINE} onClick={() => onChange(null)}><RefreshCw size={12} /> Retake</button>
        ) : (
          <button type="button" className={KEY_INK} disabled={state !== "ready"} onClick={capture}><Camera size={13} /> Capture</button>
        )}
      </div>
    </div>
  );
}
