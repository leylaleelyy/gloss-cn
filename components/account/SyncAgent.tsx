"use client";

import { useAuth } from "@/components/account/Auth";
import { useEffect } from "react";
import { useGoogleAuth } from "@/lib/google-auth";
import { applySettings } from "@/lib/settings";
import { useStore } from "@/lib/store";
import { startSync } from "@/lib/sync";

/** Runs account sync while someone is signed in, and keeps Auto theme in sync with OS changes. Renders nothing. */
export function SyncAgent() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const sessionChecked = useGoogleAuth((s) => s.sessionChecked);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      const s = useStore.getState().settings;
      if (s.theme === "auto") applySettings(s);
    };
    mq.addEventListener("change", onScheme);
    return () => mq.removeEventListener("change", onScheme);
  }, []);
  useEffect(() => {
    if (!isLoaded || !sessionChecked || !isSignedIn || !userId) return;
    useStore.getState().hydrate();
    const s = startSync(userId);
    return () => s.stop();
  }, [isLoaded, sessionChecked, isSignedIn, userId]);
  return null;
}
