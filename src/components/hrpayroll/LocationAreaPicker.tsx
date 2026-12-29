// The map workspace of the Work Location page: a panel on the left (the page's list, or its form) and one large map on the
// right that stays in view for both. While browsing, the map shows the saved locations and goes to the selected one. While
// a location is being added or edited, the map places its point: click it, drag the pin, search an address or use the
// device location; the marked area is a circle of RadiusMeters around the point, and the street address is fetched for it.
// The point's inputs are handed to the panel, so the form and the map always show the same value.
import { Fragment, memo, useEffect, useMemo, useRef, useState } from "react";
import { Circle, CircleMarker, MapContainer, Marker, Popup, TileLayer, Tooltip, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import { Crosshair, Expand, Focus, Loader2, Lock, LockOpen, MapPin, Pencil, Search } from "lucide-react";
import { toast } from "sonner";
import "leaflet/dist/leaflet.css";
import pin from "leaflet/dist/images/marker-icon.png";
import pinRetina from "leaflet/dist/images/marker-icon-2x.png";
import pinShadow from "leaflet/dist/images/marker-shadow.png";
import { HR_FIELD, HR_LBL, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";

export interface GeoValue {
  latitude: string;
  longitude: string;
  radius: string;
  address: string;
}

export const emptyGeo: GeoValue = { latitude: "", longitude: "", radius: "100", address: "" };

/** A location already saved, shown on the map for reference. */
export interface SavedPlace {
  id: string;
  name: string;
  code: string;
  lat: number;
  lng: number;
  radius: number;
  active: boolean;
  employees?: number;
}

// Leaflet's default pin references image files by URL, which bundlers do not resolve -- point it at the bundled copies once.
let iconPatched = false;
function patchIcon() {
  if (iconPatched) return;
  iconPatched = true;
  delete (L.Icon.Default.prototype as unknown as { _getIconUrl?: unknown })._getIconUrl;
  L.Icon.Default.mergeOptions({ iconRetinaUrl: pinRetina, iconUrl: pin, shadowUrl: pinShadow });
}

const DEFAULT_CENTER: [number, number] = [22.5726, 88.3639]; // Kolkata, with no point and nothing saved yet

// The limits the server enforces (backend/routes/workLocationMaster.js).
const MIN_RADIUS = 10;
const MAX_RADIUS = 100000;

const errCls = "text-[0.6875rem] text-destructive mt-1";
// One host (OpenStreetMap serves it over a single fast connection), tiles load while panning, and a wider ring is kept so
// moving back doesn't reload.
const TILES = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
  keepBuffer: 4,
  updateWhenIdle: false,
  updateWhenZooming: false,
};
const areaStyle = { color: "#b45309", weight: 2, fillColor: "#f59e0b", fillOpacity: 0.2 };
const savedStyle = { color: "#475569", weight: 1.5, fillColor: "#64748b", fillOpacity: 0.15 };

const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
const within = (n: number, limit: number) => Number.isFinite(n) && Math.abs(n) <= limit;
const validPoint = (lat: number, lng: number) => within(lat, 90) && within(lng, 180);
const validRadius = (n: number) => Number.isFinite(n) && n >= MIN_RADIUS && n <= MAX_RADIUS;
const withDefaults = (value: unknown): GeoValue => ({ ...emptyGeo, ...(value && typeof value === "object" ? value : {}) });

/** Names of the map fields that are still empty or out of range (Save stays off until there are none). */
export function geoMissing(value: unknown): string[] {
  const v = withDefaults(value);
  return [
    ...(within(num(v.latitude), 90) ? [] : ["Latitude"]),
    ...(within(num(v.longitude), 180) ? [] : ["Longitude"]),
    ...(validRadius(num(v.radius)) ? [] : ["Area radius (metres)"]),
  ];
}

// Leaflet's popup drawn as a sheet box.
// The canvas is larger than its (zero-width) pane, so the app's phone rule "canvas { max-width: 100% }" would hide it.
const MAP_LOOK = "[&_canvas]:!max-w-none [&_.leaflet-popup-content-wrapper]:rounded-none [&_.leaflet-popup-content-wrapper]:border [&_.leaflet-popup-content-wrapper]:border-foreground [&_.leaflet-popup-content-wrapper]:bg-card [&_.leaflet-popup-content-wrapper]:text-foreground [&_.leaflet-popup-content]:m-3 [&_.leaflet-popup-tip]:bg-foreground";
const QUICK_RADII = [50, 100, 200, 500];
const distanceText = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

/** How the area being placed sits among the active saved ones. Information only. */
function neighbours(point: [number, number], radius: number, others: SavedPlace[]) {
  const ranked = others.filter((s) => s.active)
    .map((s) => ({ ...s, d: L.latLng(point[0], point[1]).distanceTo([s.lat, s.lng]) }))
    .sort((a, b) => a.d - b.d);
  return { nearest: ranked[0], overlapping: ranked.filter((s) => s.d < s.radius + radius) };
}

const fitPlaces = (map: L.Map, points: [number, number][]) => map.flyToBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 16, duration: 0.4 });

// flyTo, not fitBounds: a second move asked for while the first is still running replaces it instead of being ignored.
const fitArea = (map: L.Map, bounds: L.LatLngBounds) => map.flyToBounds(bounds, { padding: [24, 24], maxZoom: 18, duration: 0.4 });

/** "22.5726, 88.3639" as copied from a maps app. */
function parsePair(text: string): [number, number] | null {
  const m = text.trim().match(/^\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
  if (!m) return null;
  const la = Number(m[1]), ln = Number(m[2]);
  return validPoint(la, ln) ? [la, ln] : null;
}

// The slider covers the whole allowed range on a log scale, so 10-500 m still gets fine steps. Rounded to 2 figures.
const toSlider = (r: number) => (Math.log10(r / MIN_RADIUS) / Math.log10(MAX_RADIUS / MIN_RADIUS)) * 100;
const fromSlider = (t: number) => Number((MIN_RADIUS * (MAX_RADIUS / MIN_RADIUS) ** (t / 100)).toPrecision(2));

/** OpenStreetMap's Nominatim. Addresses in English: they are printed on letters and exports. */
const GEO_HOST = "https://nominatim.openstreetmap.org";
const answers = new Map<string, unknown>();
async function nominatim(path: string, params: Record<string, string>, signal?: AbortSignal) {
  const url = `${GEO_HOST}/${path}?${new URLSearchParams({ format: "jsonv2", "accept-language": "en", ...params })}`;
  // A place already asked about answers at once, and isn't asked again (the service allows about one request a second).
  if (answers.has(url)) return answers.get(url) as never;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.json();
  if (answers.size > 200) answers.clear();
  answers.set(url, body);
  return body;
}

/** The address for a point, or null when there is none or the service can't be reached. */
async function reverseGeocode(lat: string, lng: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const j = await nominatim("reverse", { zoom: "18", lat, lon: lng }, signal);
    return typeof j?.display_name === "string" ? j.display_name : null;
  } catch {
    return null;
  }
}

interface Place { lat: number; lng: number; name: string }

/** Places matching a typed address or name: within about 100 km of where the map is, else anywhere. */
async function searchPlaces(q: string, near?: L.LatLng): Promise<Place[]> {
  try {
    const look = (where: Record<string, string>): Promise<{ lat: string; lon: string; display_name?: string }[]> => nominatim("search", { limit: "6", q, ...where });
    let hits = near ? await look({ viewbox: near.toBounds(200_000).toBBoxString(), bounded: "1" }) : [];
    if (!hits.length) hits = await look({});
    return hits.map((h) => ({ lat: parseFloat(h.lat), lng: parseFloat(h.lon), name: String(h.display_name || "") }));
  } catch {
    return [];
  }
}

/** Click on the map to move the point; keeps the marked area (or, with no point yet, the saved locations) in view. */
function MapBehaviour({ point, radius, saved = [], onPick }: { point: [number, number] | null; radius: number; saved?: SavedPlace[]; onPick: (lat: number, lng: number) => void }) {
  const map = useMap();
  // The wheel zooms as soon as the pointer is moved on the map, but not while the page is being scrolled across it (the
  // pointer is still then), so a scroll neither gets stuck on the map nor loses the place.
  useMapEvents({
    click: (e) => onPick(e.latlng.lat, e.latlng.lng),
    mousemove: (e) => { if (e.originalEvent.movementX || e.originalEvent.movementY) map.scrollWheelZoom.enable(); },
    mouseout: () => map.scrollWheelZoom.disable(),
  });
  // Re-measure whenever the box changes size (a dialog animating open, the sidebar folding, a phone turning).
  useEffect(() => {
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(map.getContainer());
    return () => ro.disconnect();
  }, [map]);
  const key = point ? `${point[0]},${point[1]},${radius}` : saved.map((s) => `${s.lat},${s.lng}`).join(";");
  useEffect(() => {
    // Wait for typing or sliding to pause, then move the map only if the area is cut off or too small to see.
    const t = setTimeout(() => {
      if (point) {
        // (Not L.circle().getBounds(): that needs the circle to be on a map already.)
        const bounds = L.latLng(point[0], point[1]).toBounds(radius * 2);
        const width = map.latLngToContainerPoint(bounds.getSouthEast()).x - map.latLngToContainerPoint(bounds.getNorthWest()).x;
        if (!map.getBounds().contains(bounds) || (width < 60 && map.getZoom() < 18)) fitArea(map, bounds);
      } else if (saved.length) {
        fitPlaces(map, saved.map((s) => [s.lat, s.lng]));
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map]);
  return null;
}

/** The saved locations. Drawn once: typing, sliding and dragging the new point don't draw them again. */
const SavedPlaces = memo(function SavedPlaces({ places, selectedId, onSelect, onEdit }: {
  places: SavedPlace[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  onEdit?: (id: string) => void;
}) {
  const map = useMap();
  const dots = useRef(new Map<string, L.CircleMarker>());
  // Picked in the list (or on the map): go to its area, with room above it for its card, and open the card. After the map's own fit (see MapBehaviour).
  useEffect(() => {
    const s = places.find((x) => x.id === selectedId);
    if (!s) { map.closePopup(); return; }
    const open = () => dots.current.get(s.id)?.openPopup();
    const t = setTimeout(() => {
      map.flyToBounds(L.latLng(s.lat, s.lng).toBounds(s.radius * 2), { paddingTopLeft: [30, 200], paddingBottomRight: [30, 20], maxZoom: 17, duration: 0.5 });
      map.once("moveend", open);
    }, 270);
    return () => { clearTimeout(t); map.off("moveend", open); };
  }, [map, places, selectedId]);
  return (
    <>
      {places.map((s) => {
        const style = s.id === selectedId ? areaStyle : savedStyle;
        return (
          <Fragment key={s.id}>
            <Circle center={[s.lat, s.lng]} radius={s.radius} interactive={false} pathOptions={{ ...style, dashArray: s.active ? undefined : "4 4" }} />
            {/* Pressing a saved location opens its card; it doesn't move the point being placed. */}
            <CircleMarker ref={(el) => { if (el) dots.current.set(s.id, el); else dots.current.delete(s.id); }} center={[s.lat, s.lng]} radius={8}
              bubblingMouseEvents={false} eventHandlers={{ click: () => onSelect?.(s.id) }} pathOptions={{ ...style, fillOpacity: s.active ? 0.9 : 0.3 }}>
              <Tooltip>{s.name} · {s.code}</Tooltip>
              <Popup closeButton={false} autoPan={false}>
                <div className="min-w-[11rem] font-body">
                  <div className="font-heading text-sm font-bold">{s.name}</div>
                  <div className={HR_LBL}>{s.code}</div>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Area (m)</dt><dd className="text-right font-heading font-semibold tabular-nums">{s.radius}</dd>
                    {s.employees != null && <><dt className="text-muted-foreground">Employees</dt><dd className="text-right font-heading font-semibold tabular-nums">{s.employees}</dd></>}
                    <dt className="text-muted-foreground">Status</dt><dd className="text-right">{s.active ? "Active" : "Inactive"}</dd>
                  </dl>
                  {onEdit && <button type="button" onClick={() => onEdit(s.id)} className={`${KEY_LINE} mt-3 h-8 w-full`}><Pencil size={12} /> Edit</button>}
                </div>
              </Popup>
            </CircleMarker>
          </Fragment>
        );
      })}
    </>
  );
});

export function LocationWorkspace({ value, onChange, home, saved, currentId, selectedId, onSelect, onEditSaved, children }: {
  /** The point being placed; null while browsing the saved locations. */
  value: GeoValue | null;
  onChange: (v: GeoValue) => void;
  /** Where the location being edited is saved. Its pin is locked until "Move pin" is pressed, so a stray touch on the map
   *  can't move an office. Leave out for a new location. */
  home?: Pick<SavedPlace, "lat" | "lng"> & { address: string };
  /** Saved locations to draw. */
  saved: SavedPlace[];
  /** What the form is open on (the location's id, or any other key for a new one); undefined while browsing. The one being
   *  edited is drawn as the pin instead of among the saved ones. */
  currentId?: string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Opens a saved location for editing, from its card on the map. */
  onEditSaved?: (id: string) => void;
  /** The left panel; `geoFields` are the point's inputs, for the form to place. */
  children: (geoFields: React.ReactNode) => React.ReactNode;
}) {
  patchIcon();
  const [unlocked, setUnlocked] = useState(false);
  const locked = value != null && !!home && !unlocked;
  const placing = value != null && !locked;
  const form = withDefaults(value);
  // While the slider moves, its value stays here, so only the map redraws and not the whole page; the form gets it when
  // the slider is let go or pauses.
  const [sliding, setSliding] = useState<string | null>(null);
  const v = sliding == null ? form : { ...form, radius: sliding };
  const latest = useRef(v);
  latest.current = v;
  const seq = useRef(0);
  const request = useRef<AbortController>();
  const circle = useRef<L.Circle>(null);
  const [renderer] = useState(() => L.canvas({ padding: 0.5, tolerance: 6 }));
  const typing = useRef<ReturnType<typeof setTimeout>>();
  const mapRef = useRef<L.Map>(null);
  const mapBox = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<"" | "address" | "search" | "gps">("");
  const [query, setQuery] = useState("");
  const [full, setFull] = useState(false);
  const [places, setPlaces] = useState<Place[]>([]);

  const lat = num(v.latitude);
  const lng = num(v.longitude);
  const point: [number, number] | null = validPoint(lat, lng) ? [lat, lng] : null;
  const radiusOk = validRadius(num(v.radius));
  const radius = radiusOk ? num(v.radius) : Number(emptyGeo.radius);
  const others = useMemo(() => saved.filter((s) => s.id !== currentId && validPoint(s.lat, s.lng)), [saved, currentId]);
  const editSaved = useMemo(() => onEditSaved && ((id: string) => { setFull(false); onEditSaved(id); }), [onEditSaved]);

  const movedBy = point && home ? L.latLng(home.lat, home.lng).distanceTo(point) : 0;

  const near = point ? neighbours(point, radius, others) : null;

  // Kept in `latest` at once, so a second change made before the next draw builds on the first.
  const patch = (p: Partial<GeoValue>) => {
    latest.current = { ...latest.current, ...p };
    onChange(latest.current);
  };

  // Full screen: the map box fills the window in the browser's top layer (a popover), above the header and menus. The
  // browser's own full-screen mode is missing on iPhones. Escape closes it.
  useEffect(() => {
    const box = mapBox.current;
    if (!full || !box?.showPopover) return;
    box.popover = "manual";
    box.showPopover();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (box.matches(":popover-open")) box.hidePopover();
      box.popover = null;
    };
  }, [full]);

  // Another record opened (or the form closed): whatever is still on its way belongs to the previous one.
  useEffect(() => () => {
    seq.current++;
    request.current?.abort();
    clearTimeout(typing.current);
    setSliding(null);
    setBusy("");
    setPlaces([]);
    setQuery("");
    setUnlocked(false);
  }, [currentId]);

  const endSlide = useRef<() => void>(() => undefined);
  endSlide.current = () => {
    if (sliding == null) return;
    patch({ radius: sliding });
    setSliding(null);
  };
  useEffect(() => {
    if (sliding == null) return;
    const t = setTimeout(() => endSlide.current(), 150);
    return () => clearTimeout(t);
  }, [sliding]);

  /** Look the address up for a point. Dropped if the form's point has changed since (moved again, reset, another record
   *  opened), so an address never lands on a different place. */
  const fetchAddress = async (latitude: string, longitude: string) => {
    const my = ++seq.current;
    request.current?.abort();
    request.current = new AbortController();
    setBusy("address");
    const addr = await reverseGeocode(latitude, longitude, request.current.signal);
    if (my !== seq.current) return;
    setBusy("");
    if (latest.current.latitude !== latitude || latest.current.longitude !== longitude) return;
    if (addr) patch({ address: addr.slice(0, 500) });
    else toast.error("Couldn't fetch an address for this point. You can type it in.");
  };

  /** Move the point. The old address belonged to the old point, so it goes; the new one is looked up unless given. */
  const setPoint = (la: number, ln: number, address = "") => {
    setPlaces([]);
    if (!placing) return void mapRef.current?.flyTo([la, ln], 17, { duration: 0.5 }); // browsing: just look there
    clearTimeout(typing.current);
    const latitude = la.toFixed(6), longitude = ln.toFixed(6);
    patch({ latitude, longitude, address: address.slice(0, 500) });
    if (!address) void fetchAddress(latitude, longitude);
  };

  /** Latitude / Longitude typed in: the address follows when typing stops. */
  const typeCoord = (p: Pick<GeoValue, "latitude"> | Pick<GeoValue, "longitude">) => {
    const next = { ...latest.current, ...p };
    patch({ ...p, address: "" });
    clearTimeout(typing.current);
    if (!validPoint(num(next.latitude), num(next.longitude))) return;
    typing.current = setTimeout(() => {
      if (latest.current.latitude === next.latitude && latest.current.longitude === next.longitude) void fetchAddress(next.latitude, next.longitude);
    }, 800);
  };
  /** "22.5726, 88.3639" pasted into either box fills both. */
  const pasteCoord = (e: React.ClipboardEvent) => {
    const pair = parsePair(e.clipboardData.getData("text"));
    if (!pair || locked) return;
    e.preventDefault();
    setPoint(pair[0], pair[1]);
  };

  const find = async () => {
    const q = query.trim();
    if (!q) return;
    const pair = parsePair(q);
    if (pair) return setPoint(pair[0], pair[1]);
    const my = ++seq.current;
    setBusy("search");
    const hits = await searchPlaces(q, mapRef.current?.getCenter());
    if (my !== seq.current) return;
    setBusy("");
    if (!hits.length) toast.error("No place found for that search.");
    else if (hits.length === 1) setPoint(hits[0].lat, hits[0].lng, hits[0].name);
    else setPlaces(hits);
  };

  const useMyLocation = () => {
    if (!navigator.geolocation) return void toast.error("This browser cannot share its location.");
    const my = ++seq.current;
    setBusy("gps");
    navigator.geolocation.getCurrentPosition(
      (p) => { if (my === seq.current) { setBusy(""); setPoint(p.coords.latitude, p.coords.longitude); } },
      () => { if (my === seq.current) { setBusy(""); toast.error("Couldn't read your location. Allow location access and try again."); } },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };

  const showAll = () => {
    const points: [number, number][] = [...others.map((s): [number, number] => [s.lat, s.lng]), ...(point ? [point] : [])];
    if (mapRef.current && points.length) fitPlaces(mapRef.current, points);
  };

  const icon = (on: boolean, Icon: React.ElementType) => (on ? <Loader2 size={12} className="animate-spin" /> : <Icon size={12} />);
  const star = <span className="text-destructive">*</span>;

  const geoFields = (
    <div className="min-w-0 flex flex-col gap-3.5">
      <div>
        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className={`block mb-1.5 ${HR_LBL}`}>Latitude {star}</span>
            <input className={HR_FIELD} inputMode="decimal" readOnly={locked} aria-readonly={locked} value={v.latitude} placeholder="e.g. 22.572600" onPaste={pasteCoord} onChange={(e) => typeCoord({ latitude: e.target.value })} />
          </label>
          <label>
            <span className={`block mb-1.5 ${HR_LBL}`}>Longitude {star}</span>
            <input className={HR_FIELD} inputMode="decimal" readOnly={locked} aria-readonly={locked} value={v.longitude} placeholder="e.g. 88.363900" onPaste={pasteCoord} onChange={(e) => typeCoord({ longitude: e.target.value })} />
          </label>
        </div>
        {v.latitude.trim() !== "" && !within(lat, 90) && <p className={errCls}>Latitude must be a number between -90 and 90</p>}
        {v.longitude.trim() !== "" && !within(lng, 180) && <p className={errCls}>Longitude must be a number between -180 and 180</p>}
        {home && (locked ? (
          <div className="mt-2 flex items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Lock size={12} className="shrink-0" /> Pin locked</span>
            <button type="button" onClick={() => setUnlocked(true)} className={`${KEY_LINE} h-8 px-3`}><LockOpen size={12} /> Move pin</button>
          </div>
        ) : (
          <div className="mt-2 flex items-center justify-between gap-3 text-xs" aria-live="polite">
            <span className={movedBy > 0 ? "font-semibold text-destructive" : "text-muted-foreground"}>{movedBy > 0 ? `Pin moved ${distanceText(movedBy)} from its saved place` : "Pin unlocked: it can be moved now"}</span>
            <button type="button" onClick={() => { if (movedBy > 0) setPoint(home.lat, home.lng, home.address); setUnlocked(false); }} className={`${KEY_LINE} h-8 shrink-0 px-3`}><Lock size={12} /> {movedBy > 0 ? "Put it back" : "Lock"}</button>
          </div>
        ))}
      </div>
      <div>
        <label>
          <span className={`block mb-1.5 ${HR_LBL}`}>Area radius (metres) {star}</span>
          <input className={HR_FIELD} type="number" min={MIN_RADIUS} max={MAX_RADIUS} value={v.radius} onChange={(e) => patch({ radius: e.target.value })} />
        </label>
        {!radiusOk && <p className={errCls}>Area radius must be between {MIN_RADIUS} and {MAX_RADIUS} metres</p>}
        <input type="range" min={0} max={100} step={1} value={toSlider(radius)} onChange={(e) => setSliding(String(fromSlider(Number(e.target.value))))} onPointerUp={() => endSlide.current()} onBlur={() => endSlide.current()} className="block w-full mt-2" style={{ accentColor: "hsl(var(--foreground))" }} aria-label="Area radius" aria-valuetext={`${radius} m`} />
        <div className="mt-2 flex border border-foreground">
          {QUICK_RADII.map((r, i) => (
            <button key={r} type="button" aria-pressed={num(v.radius) === r} onClick={() => patch({ radius: String(r) })}
              className={`${i ? "border-l border-foreground " : ""}h-8 flex-1 font-heading text-[0.6875rem] font-semibold tabular-nums transition-colors ${num(v.radius) === r ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>{r} m</button>
          ))}
        </div>
        {near?.nearest && (
          <div className="mt-3 border-l-2 border-foreground pl-3 text-xs leading-relaxed">
            <p>Nearest: {near.nearest.name}, {distanceText(near.nearest.d)}</p>
            {near.overlapping.length > 0 && <p className="text-destructive">Overlaps {near.overlapping.map((s) => s.name).join(", ")}</p>}
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <label htmlFor="work-location-address" className={HR_LBL}>Address</label>
          <button type="button" disabled={!point || busy === "address"} onClick={() => void fetchAddress(v.latitude, v.longitude)} className="text-xs font-semibold text-foreground underline-offset-2 hover:underline inline-flex items-center gap-1 disabled:opacity-40">
            {icon(busy === "address", MapPin)} Fetch address from map
          </button>
        </div>
        <textarea id="work-location-address" className={`${HR_FIELD.replace("h-9 ", "")} flex-1 py-2 min-h-[6rem]`} maxLength={500} value={v.address} placeholder="Filled from the map point — you can edit it" onChange={(e) => patch({ address: e.target.value })} />
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 bg-card lg:h-[calc(100dvh-8rem)] lg:min-h-[40rem] lg:grid-cols-[23rem_minmax(0,1fr)]" style={{ border: HR_RULE }}>
      <div className="flex min-h-0 min-w-0 flex-col border-t border-foreground lg:border-r lg:border-t-0">{children(geoFields)}</div>
      {/* First on a phone, where the panel comes below it. */}
      <div className="order-first flex min-w-0 flex-col lg:order-none lg:min-h-0">
        <div className="flex flex-col gap-2 p-3 sm:flex-row sm:flex-wrap" style={{ borderBottom: HR_RULE }}>
          <div className="relative sm:flex-1 sm:min-w-[14rem] flex gap-2">
            <input className={HR_FIELD} value={query} placeholder="Search an address or place on the map" onChange={(e) => { setQuery(e.target.value); setPlaces([]); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } else if (e.key === "Escape") setPlaces([]); }} />
            <button type="button" onClick={find} disabled={busy === "search" || !query.trim()} className={`${KEY_LINE} h-9 px-4 shrink-0`}>
              {icon(busy === "search", Search)} Find
            </button>
            {places.length > 0 && (
              <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-72 overflow-y-auto border border-foreground bg-card shadow-lg">
                {places.map((p, i) => (
                  <li key={i} className={i ? "border-t border-border" : ""}>
                    <button type="button" onClick={() => setPoint(p.lat, p.lng, p.name)} className="w-full px-3 py-2 text-left text-xs hover:bg-primary/10 focus:bg-primary/10 focus:outline-none">{p.name}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={useMyLocation} disabled={busy === "gps"} className={`${KEY_LINE} h-9 px-4`}>
            {icon(busy === "gps", Crosshair)} Use my location
          </button>
        </div>
        {/* isolate: Leaflet's own layers must stay under the result list, menus and dialogs. */}
        <div ref={mapBox} className={`isolate ${full ? "fixed inset-0 m-0 h-dvh w-screen max-h-none max-w-none border-0 p-0" : "relative h-96 sm:h-[28rem] lg:h-auto lg:min-h-0 lg:flex-1"} ${MAP_LOOK}`}>
          <div className="absolute right-2 top-2 z-[1000] flex items-end gap-1.5">
            <button type="button" onClick={showAll} disabled={!others.length && !point} className={`${KEY_LINE} h-8 px-3`}><Focus size={12} /> Show all</button>
            <button type="button" aria-pressed={full} onClick={() => setFull((f) => !f)} className={`${full ? KEY_INK : KEY_LINE} h-8 px-3`}><Expand size={12} /> Full screen</button>
          </div>
          <MapContainer ref={mapRef} renderer={renderer} center={point ?? (others[0] ? [others[0].lat, others[0].lng] : DEFAULT_CENTER)} zoom={point || others.length ? 14 : 5} style={{ height: "100%", width: "100%" }} scrollWheelZoom={false}>
            <TileLayer {...TILES} />
            <SavedPlaces places={others} selectedId={selectedId} onSelect={onSelect} onEdit={editSaved} />
            {point && (
              <>
                <Circle ref={circle} center={point} radius={radius} interactive={false} pathOptions={areaStyle} />
                {/* The area follows the pin while it is dragged, moved directly on the map (the form is updated on release). */}
                <Marker position={point} draggable={!locked} autoPan eventHandlers={{ drag: (e) => circle.current?.setLatLng((e.target as L.Marker).getLatLng()), dragend: (e) => { const p = (e.target as L.Marker).getLatLng(); setPoint(p.lat, p.lng); } }} />
              </>
            )}
            <MapBehaviour point={point} radius={radius} saved={others} onPick={(la, ln) => { if (placing) setPoint(la, ln); else if (locked) toast.info("The pin is locked. Press Move pin to change this location.", { id: "pin-locked" }); }} />
          </MapContainer>
        </div>
        {value != null && <p className="flex items-start gap-1.5 px-3 py-2 text-xs text-muted-foreground" style={{ borderTop: HR_RULE }}><MapPin size={12} className="mt-0.5 shrink-0" /> {locked ? "The pin is locked, so touching the map can't move it. Press Move pin to change this location." : "Click the map or drag the pin to set the location. The shaded circle is the marked work area."}</p>}
      </div>
    </div>
  );
}

/** Read-only map of a saved location with its marked area -- used in the View dialog. */
export function LocationMapView({ latitude, longitude, radius }: { latitude: number; longitude: number; radius: number }) {
  patchIcon();
  const point: [number, number] = [Number(latitude), Number(longitude)];
  if (!validPoint(point[0], point[1])) return <span className="text-muted-foreground">No location</span>;
  return (
    <div className="isolate border border-foreground/40" style={{ height: 260 }}>
      <MapContainer center={point} zoom={16} style={{ height: "100%", width: "100%" }} scrollWheelZoom={false}>
        <TileLayer {...TILES} />
        <Circle center={point} radius={radius} pathOptions={areaStyle} />
        <Marker position={point} />
        <MapBehaviour point={point} radius={radius} onPick={() => undefined} />
      </MapContainer>
    </div>
  );
}

/** Where the phone said it was (with how far that may be off) against the office and its area. */
export function PunchMap({ at, accuracyM, office }: { at: { lat: number; lng: number }; accuracyM: number | null; office: { lat: number; lng: number; radius: number; name: string } | null }) {
  patchIcon();
  const me: [number, number] = [at.lat, at.lng];
  const bounds = L.latLng(me).toBounds(Math.max(80, (accuracyM ?? 0) * 2));
  if (office) bounds.extend(L.latLng(office.lat, office.lng).toBounds(office.radius * 2));
  return (
    <div className="isolate border border-foreground/40" style={{ height: 280 }}>
      <MapContainer bounds={bounds} style={{ height: "100%", width: "100%" }} scrollWheelZoom={false}>
        <TileLayer {...TILES} />
        {office && <><Circle center={[office.lat, office.lng]} radius={office.radius} pathOptions={areaStyle} /><Marker position={[office.lat, office.lng]}><Tooltip permanent direction="top" offset={[0, -36]}>{office.name}</Tooltip></Marker></>}
        {accuracyM != null && <Circle center={me} radius={accuracyM} pathOptions={{ color: "#2563eb", weight: 1, dashArray: "4 4", fillOpacity: 0.08 }} />}
        <CircleMarker center={me} radius={7} pathOptions={{ color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 }}><Tooltip permanent direction="bottom" offset={[0, 8]}>Phone</Tooltip></CircleMarker>
      </MapContainer>
    </div>
  );
}
