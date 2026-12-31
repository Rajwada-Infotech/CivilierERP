import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

// Kept in memory only: a page reload starts fresh.
const store = new Map<string, string>();
const LIMIT = 200;
/** Forgets every visit (tests). */
export const clearBackMemory = () => store.clear();

/**
 * A page's choices (filters, tab, page number) are remembered per browser history entry, so pressing Back returns to the
 * page as it was left, while opening it again from the menu is a new visit and starts from the defaults.
 *   const saved = useBackMemory<Choices>("my-page");      // undefined on a new visit
 *   useSaveBackMemory("my-page", { preset, search });     // saved whenever it changes
 */
export function useBackMemory<T>(name: string): T | undefined {
  const { key } = useLocation();
  const [saved] = useState(() => { const s = store.get(`${name}:${key}`); return s === undefined ? undefined : (JSON.parse(s) as T); });
  return saved;
}

export function useSaveBackMemory(name: string, choices: unknown) {
  const { key } = useLocation();
  const id = `${name}:${key}`, text = JSON.stringify(choices);
  useEffect(() => {
    store.delete(id); // re-added last, so the oldest visits are dropped first
    store.set(id, text);
    if (store.size > LIMIT) store.delete(store.keys().next().value as string);
  }, [id, text]);
}

/** useState for one choice that Back should bring back. `name` must be unique on the page. */
export function useBackState<T>(name: string, initial: T) {
  const saved = useBackMemory<{ v: T }>(name);
  const [value, setValue] = useState<T>(saved ? saved.v : initial);
  useSaveBackMemory(name, { v: value });
  return [value, setValue] as const;
}

/** Runs `then` when `on` changes, but not on the first render: a list keeps the page it came back to. */
export function useOnChange(on: unknown, then: () => void) {
  const text = JSON.stringify(on);
  const last = useRef(text);
  useEffect(() => {
    if (last.current === text) return;
    last.current = text;
    then();
  }); // every render on purpose: `then` is a new function each time, the text decides
}
