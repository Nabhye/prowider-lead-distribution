"use client";

import { useEffect, useRef, useState } from "react";

export type LiveStatus = "connecting" | "live" | "reconnecting";

/**
 * Subscribes to /api/events (Server-Sent Events) and calls `onUpdate` when
 * dashboard data changes. EventSource reconnects automatically; a slow
 * fallback poll covers networks/proxies that block streaming.
 */
export function useLiveUpdates(onUpdate: () => void, fallbackPollMs = 20_000): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const cb = useRef(onUpdate);
  cb.current = onUpdate;

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("ready", () => setStatus("live"));
    es.addEventListener("update", () => {
      setStatus("live");
      cb.current();
    });
    es.onerror = () => setStatus("reconnecting");
    // Stream re-opens periodically (serverless limits): refresh on reconnect so nothing is missed.
    es.onopen = () => cb.current();
    const poll = setInterval(() => cb.current(), fallbackPollMs);
    return () => {
      es.close();
      clearInterval(poll);
    };
  }, [fallbackPollMs]);

  return status;
}
