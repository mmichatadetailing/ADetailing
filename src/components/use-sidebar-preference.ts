"use client";

import { useSyncExternalStore } from "react";

const storageKey = "adetailing-sidebar-collapsed";
const changeEvent = "adetailing:sidebar-change";
let inMemoryChoice: boolean | undefined;

function readChoice() {
  if (inMemoryChoice !== undefined) return inMemoryChoice;
  try { return window.localStorage.getItem(storageKey) === "true"; }
  catch { return false; }
}

function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return;
    inMemoryChoice = undefined;
    notify();
  };
  window.addEventListener(changeEvent, notify);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(changeEvent, notify);
    window.removeEventListener("storage", onStorage);
  };
}

const getServerCollapsed = () => false;

export function useSidebarPreference() {
  const collapsed = useSyncExternalStore(subscribe, readChoice, getServerCollapsed);
  function toggle() {
    const next = !readChoice();
    try {
      window.localStorage.setItem(storageKey, String(next));
      inMemoryChoice = undefined;
    } catch { inMemoryChoice = next; }
    window.dispatchEvent(new Event(changeEvent));
  }
  return { collapsed, toggle };
}
