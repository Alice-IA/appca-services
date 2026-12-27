"use client";

import { useEffect } from "react";
import {
  getInsForgeBrowserClient,
  isInsForgePublicConfigured,
} from "@/lib/insforge";

/**
 * Selective Realtime subscription ONLY for live commercial operations in a business
 * (per architecture §26: avoid unnecessary subscriptions across every dashboard query).
 */
export function useOperationsRealtime(params: {
  businessId: string | null;
  enabled: boolean;
  onOperationEvent: () => void;
}): void {
  const { businessId, enabled, onOperationEvent } = params;

  useEffect(() => {
    if (!enabled || !businessId || !isInsForgePublicConfigured()) {
      return;
    }

    let cancelled = false;
    const channelName = `business:${businessId}:operations`;

    const setup = async () => {
      try {
        const client = getInsForgeBrowserClient();
        await client.realtime.connect();
        if (cancelled) return;
        await client.realtime.subscribe(channelName);
        client.realtime.on("loyalty.transaction.completed", () => {
          if (!cancelled) onOperationEvent();
        });
      } catch {
        // Realtime is progressive enhancement; never break dashboard rendering on socket error
      }
    };

    void setup();

    return () => {
      cancelled = true;
      try {
        const client = getInsForgeBrowserClient();
        client.realtime.unsubscribe(channelName);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [businessId, enabled, onOperationEvent]);
}
