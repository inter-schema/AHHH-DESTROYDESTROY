import type { ChaosEventRecord, RustChaosSyncRequest, RustChaosSyncResponse } from "./types.js";

export class ChaosBackendClient {
  private readonly sessionId: string;
  private syncAccumSec = 0;
  private inflight = false;
  private offlineFallback = false;

  constructor(sessionId = "pelican_campus_chaos_v1") {
    this.sessionId = sessionId;
  }

  public async tickSync(
    dtSec: number,
    params: {
      chaosEnabled: boolean;
      speedMps: number;
      overWater: boolean;
      stanMounted: boolean;
      espressoActive: boolean;
      events: ChaosEventRecord[];
    },
    onResponse?: (resp: RustChaosSyncResponse) => void
  ): Promise<void> {
    if (this.offlineFallback || typeof fetch !== "function") return;
    this.syncAccumSec += dtSec;

    const hasUrgentEvent = params.events.some(
      (e) => e.kind === "stan_orbit" || e.kind === "espresso_overdose" || e.kind === "laser_fire"
    );
    if (!hasUrgentEvent && params.events.length === 0 && this.syncAccumSec < 0.65) {
      return;
    }
    if (this.inflight) return;

    this.syncAccumSec = 0;
    const payload: RustChaosSyncRequest = {
      sessionId: this.sessionId,
      chaosEnabled: params.chaosEnabled,
      dtSec,
      speedMps: params.speedMps,
      overWater: params.overWater,
      stanMounted: params.stanMounted,
      espressoActive: params.espressoActive,
      events: params.events.splice(0, params.events.length),
    };

    this.inflight = true;
    try {
      const res = await fetch("/api/chaos/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        this.offlineFallback = true;
        return;
      }
      const data = (await res.json()) as RustChaosSyncResponse;
      if (onResponse) onResponse(data);
    } catch {
      this.offlineFallback = true;
    } finally {
      this.inflight = false;
    }
  }

  public async resetSession(): Promise<void> {
    if (this.offlineFallback || typeof fetch !== "function") return;
    try {
      await fetch("/api/chaos/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: this.sessionId }),
      });
    } catch {
      this.offlineFallback = true;
    }
  }
}
