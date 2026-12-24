import { useEffect, useState } from "react";

export type AlgorandPaySessionStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMING"
  | "CONFIRMED"
  | "EXPIRED"
  | "FAILED";

export interface AlgorandPayStatusSnapshot {
  status: AlgorandPaySessionStatus;
  txId: string | null;
  confirmedRound: number | null;
  error: string | null;
  transport: "sse" | "polling" | "idle";
}

export interface UseAlgorandPayStatusOptions {
  /** Gateway base URL (e.g. "https://pay.frynetworks.com") */
  gatewayBaseUrl?: string;
  sessionId?: string | null;
  initialStatus?: AlgorandPaySessionStatus;
  pollIntervalMs?: number;
  enabled?: boolean;
}

export function useAlgorandPayStatus(
  options: UseAlgorandPayStatusOptions,
): AlgorandPayStatusSnapshot {
  const {
    gatewayBaseUrl,
    sessionId,
    initialStatus = "PENDING_PAYMENT",
    pollIntervalMs = 3_000,
    enabled = true,
  } = options;

  const [snapshot, setSnapshot] = useState<AlgorandPayStatusSnapshot>({
    status: initialStatus,
    txId: null,
    confirmedRound: null,
    error: null,
    transport: "idle",
  });

  useEffect(() => {
    if (!enabled || !gatewayBaseUrl || !sessionId) return;
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let eventSource: EventSource | null = null;

    const base = gatewayBaseUrl.replace(/\/+$/, "");

    const startPolling = () => {
      if (cancelled || pollTimer) return;
      setSnapshot((prev) => ({ ...prev, transport: "polling" }));
      const tick = async () => {
        try {
          const res = await fetch(
            `${base}/v1/sessions/${encodeURIComponent(sessionId)}`,
            { headers: { Accept: "application/json" } },
          );
          if (!res.ok) return;
          const data = (await res.json()) as {
            status?: AlgorandPaySessionStatus;
            txId?: string | null;
            confirmedRound?: number | null;
          };
          if (cancelled || !data.status) return;
          setSnapshot({
            status: data.status,
            txId: data.txId ?? null,
            confirmedRound: data.confirmedRound ?? null,
            error: null,
            transport: "polling",
          });
          if (
            data.status === "CONFIRMED" ||
            data.status === "EXPIRED" ||
            data.status === "FAILED"
          ) {
            if (pollTimer) {
              clearInterval(pollTimer);
              pollTimer = null;
            }
          }
        } catch (err) {
          if (!cancelled) {
            setSnapshot((prev) => ({
              ...prev,
              error: err instanceof Error ? err.message : String(err),
            }));
          }
        }
      };
      void tick();
      pollTimer = setInterval(() => {
        void tick();
      }, Math.max(1_000, pollIntervalMs));
    };

    if (typeof EventSource !== "undefined") {
      try {
        eventSource = new EventSource(
          `${base}/v1/sessions/${encodeURIComponent(sessionId)}/events`,
        );
        setSnapshot((prev) => ({ ...prev, transport: "sse" }));
        eventSource.onmessage = (ev) => {
          if (cancelled) return;
          try {
            const parsed = JSON.parse(String(ev.data)) as {
              status?: AlgorandPaySessionStatus;
              txId?: string | null;
              confirmedRound?: number | null;
            };
            if (parsed.status) {
              setSnapshot({
                status: parsed.status,
                txId: parsed.txId ?? null,
                confirmedRound: parsed.confirmedRound ?? null,
                error: null,
                transport: "sse",
              });
              if (
                parsed.status === "CONFIRMED" ||
                parsed.status === "EXPIRED" ||
                parsed.status === "FAILED"
              ) {
                eventSource?.close();
              }
            }
          } catch {
            // ignore non-JSON heartbeat frames
          }
        };
        eventSource.onerror = () => {
          eventSource?.close();
          eventSource = null;
          startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => {
      cancelled = true;
      eventSource?.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [enabled, gatewayBaseUrl, sessionId, pollIntervalMs]);

  return snapshot;
}
