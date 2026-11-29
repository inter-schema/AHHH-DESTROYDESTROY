import { DEMO_ACTIONS, dispatchAction, state } from "../contract.js";
import type { ChaosSnapshot, MemePopupEvent } from "./types.js";

interface PeripheralSlotAnchor {
  id: string;
  left?: string;
  right?: string;
  top?: string;
  bottom?: string;
  baseTiltDeg: number;
  skewDeg: number;
}

interface RiderColorTheme {
  title: string;
  sub: string;
  glow: string;
}

const PERIPHERAL_SLOT_ANCHORS: ReadonlyArray<PeripheralSlotAnchor> = Object.freeze([
  // 0: Left-mid (below Chaos HUD panel, strictly outside central Hero Safe Zone 32%..68% X)
  { id: "left-mid", left: "34px", top: "294px", baseTiltDeg: -14.5, skewDeg: -4.0 },
  // 1: Right-upper (below top-right camera bar)
  { id: "right-upper", right: "38px", top: "96px", baseTiltDeg: 13.0, skewDeg: 3.5 },
  // 2: Right-mid (outer right flank)
  { id: "right-mid", right: "36px", top: "35%", baseTiltDeg: 16.5, skewDeg: 4.5 },
  // 3: Right-lower (above speedometer & action dock)
  { id: "right-lower", right: "44px", bottom: "126px", baseTiltDeg: -12.5, skewDeg: -3.5 },
  // 4: Top-left edge (between TPU card and top chapter nav, above Y=24% safe zone)
  { id: "top-left-edge", left: "19%", top: "82px", baseTiltDeg: -16.0, skewDeg: -5.0 },
  // 5: Top-right edge (between chapter nav and camera pill, above Y=24% safe zone)
  { id: "top-right-edge", right: "19%", top: "84px", baseTiltDeg: 15.0, skewDeg: 4.0 },
  // 6: Left-lower-mid (above radar minimap)
  { id: "left-lower-mid", left: "42px", top: "46%", baseTiltDeg: -17.5, skewDeg: -4.5 },
  // 7: Bottom-right-flank (Rider-style low angled callout outside center lane)
  { id: "bottom-right-flank", right: "17%", bottom: "118px", baseTiltDeg: 18.0, skewDeg: 5.0 },
]);

const RIDER_MAP_THEMES: Readonly<Record<string, ReadonlyArray<RiderColorTheme>>> = Object.freeze({
  // Against green grass (Android Lawn / Lawn): Electric Magenta, Cyber Violet, Hot Coral-Pink
  grass: [
    { title: "#FF2A85", sub: "#00F5D4", glow: "rgba(255, 42, 133, 0.85)" },
    { title: "#D946EF", sub: "#FFF0F7", glow: "rgba(217, 70, 239, 0.85)" },
    { title: "#FF4D00", sub: "#FFE600", glow: "rgba(255, 77, 0, 0.85)" },
  ],
  // Against blue/teal water (Shoreline / Pond / Creek): Hot Arcade Orange-Coral, Electric Pink, Acid Magenta
  water: [
    { title: "#FF5500", sub: "#FFF3B0", glow: "rgba(255, 85, 0, 0.88)" },
    { title: "#FF1E56", sub: "#00F5D4", glow: "rgba(255, 30, 86, 0.88)" },
    { title: "#F72585", sub: "#FFE600", glow: "rgba(247, 37, 133, 0.88)" },
  ],
  // Against bronze T-Rex & warm sand courtyard: Electric Cyan-Mint, Hyper Violet, Neon Magenta
  stan: [
    { title: "#00F5D4", sub: "#FF2A85", glow: "rgba(0, 245, 212, 0.88)" },
    { title: "#A855F7", sub: "#00F5D4", glow: "rgba(168, 85, 247, 0.88)" },
    { title: "#FF2A85", sub: "#FFE600", glow: "rgba(255, 42, 133, 0.88)" },
  ],
  // Default against bright concrete pavers / Gradient Canopy / Plaza: High-contrast Cyber Neon palette
  plaza: [
    { title: "#FF2A85", sub: "#00F5D4", glow: "rgba(255, 42, 133, 0.85)" },
    { title: "#00E5FF", sub: "#FF2A85", glow: "rgba(0, 229, 255, 0.85)" },
    { title: "#A855F7", sub: "#FFE600", glow: "rgba(168, 85, 247, 0.85)" },
    { title: "#FF4500", sub: "#00F5D4", glow: "rgba(255, 69, 0, 0.85)" },
  ],
});

interface PopupSlot {
  el: HTMLDivElement;
  titleEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  ttlSec: number;
  active: boolean;
  anchorIndex: number;
  spawnSeq: number;
}

export class ChaosHudController {
  private readonly root: HTMLElement | null;
  private readonly chaosBtn: HTMLButtonElement | null;
  private readonly stageBadge: HTMLElement | null;
  private readonly comboEl: HTMLElement | null;
  private readonly scoreEl: HTMLElement | null;
  private readonly feverFillEl: HTMLElement | null;
  private readonly promptEl: HTMLElement | null;
  private readonly speedLinesEl: HTMLElement | null;
  private readonly feverBorderEl: HTMLElement | null;
  private readonly popupSlots: PopupSlot[] = [];

  private lastEnabled = false;
  private lastStage = -1;
  private lastCombo = -1;
  private lastScore = -1;
  private lastPromptText = "";
  private lastPromptClickable = false;
  private lastAnchorIndex = -1;
  private spawnCounter = 1;

  constructor() {
    if (typeof document === "undefined") {
      this.root = null;
      this.chaosBtn = null;
      this.stageBadge = null;
      this.comboEl = null;
      this.scoreEl = null;
      this.feverFillEl = null;
      this.promptEl = null;
      this.speedLinesEl = null;
      this.feverBorderEl = null;
      return;
    }

    this.root = document.getElementById("chaos-hud-panel");
    this.chaosBtn = document.getElementById("btn-chaos-mode") as HTMLButtonElement | null;
    this.stageBadge = document.getElementById("chaos-stage-badge");
    this.comboEl = document.getElementById("chaos-combo-val");
    this.scoreEl = document.getElementById("chaos-score-val");
    this.feverFillEl = document.getElementById("chaos-fever-fill");
    this.promptEl = document.getElementById("chaos-context-prompt");
    this.speedLinesEl = document.getElementById("chaos-speed-lines");
    this.feverBorderEl = document.getElementById("chaos-fever-border");

    const popupContainer = document.getElementById("chaos-meme-popups");
    if (popupContainer) {
      // Max 3 concurrent peripheral transparent Rider-style callouts
      for (let i = 0; i < 3; i++) {
        const el = document.createElement("div");
        el.className = "chaos-meme-popup is-hidden";
        const titleEl = document.createElement("span");
        titleEl.className = "chaos-meme-title";
        const subEl = document.createElement("span");
        subEl.className = "chaos-meme-sub";
        el.append(titleEl, subEl);
        popupContainer.appendChild(el);
        this.popupSlots.push({
          el,
          titleEl,
          subEl,
          ttlSec: 0,
          active: false,
          anchorIndex: i,
          spawnSeq: 0,
        });
      }
    }

    if (this.chaosBtn) {
      this.chaosBtn.addEventListener("click", () => {
        if (state.gameMode !== "free_roam") {
          dispatchAction(DEMO_ACTIONS.SET_FREE_ROAM, { enabled: true, source: "chaos_hud" });
        }
        dispatchAction(DEMO_ACTIONS.TOGGLE_CHAOS_MODE, { source: "hud" });
      });
    }

    if (this.promptEl) {
      this.promptEl.addEventListener("click", () => {
        if (state.gameMode === "free_roam" && state.chaosEnabled) {
          dispatchAction(DEMO_ACTIONS.TOGGLE_STAN_MOUNT, { source: "chaos_hud_prompt" });
        }
      });
    }
  }

  private resolveMapZoneKey(snap: ChaosSnapshot): "grass" | "water" | "stan" | "plaza" {
    if (snap.overwaterHelicopter || snap.waterZoneId !== "none") {
      return "water";
    }
    if (snap.stanMounted || snap.stanNearPrompt) {
      return "stan";
    }
    const district = String(state.activeDistrictName || "").toLowerCase();
    if (district.includes("lawn") || district.includes("android") || district.includes("meadow")) {
      return "grass";
    }
    if (district.includes("t-rex") || district.includes("stan") || district.includes("fossil")) {
      return "stan";
    }
    if (district.includes("shore") || district.includes("creek") || district.includes("pond")) {
      return "water";
    }
    return "plaza";
  }

  private pickPeripheralAnchorIndex(seedId: number, zoneKey: string): number {
    const occupied = new Set<number>();
    for (let i = 0; i < this.popupSlots.length; i++) {
      if (this.popupSlots[i].active) {
        occupied.add(this.popupSlots[i].anchorIndex);
      }
    }
    const total = PERIPHERAL_SLOT_ANCHORS.length;
    const zoneBias = zoneKey === "grass" ? 2 : zoneKey === "water" ? 4 : zoneKey === "stan" ? 6 : 0;
    const startOffset = (((seedId * 2654435761) >>> 0) + zoneBias) % total;
    for (let step = 0; step < total; step++) {
      const candidate = (startOffset + step) % total;
      if (!occupied.has(candidate) && candidate !== this.lastAnchorIndex) {
        this.lastAnchorIndex = candidate;
        return candidate;
      }
    }
    const fallback = (this.lastAnchorIndex + 1) % total;
    this.lastAnchorIndex = fallback;
    return fallback;
  }

  private pickTargetSlot(): PopupSlot {
    for (let i = 0; i < this.popupSlots.length; i++) {
      if (!this.popupSlots[i].active) {
        return this.popupSlots[i];
      }
    }
    // Recycle oldest active slot if all 3 are currently visible
    let oldest = this.popupSlots[0];
    for (let i = 1; i < this.popupSlots.length; i++) {
      if (this.popupSlots[i].spawnSeq < oldest.spawnSeq) {
        oldest = this.popupSlots[i];
      }
    }
    return oldest;
  }

  public update(dt: number, snap: ChaosSnapshot, newPopups: MemePopupEvent[]): void {
    if (!this.root) return;

    const showPanel = snap.chaosEnabled && state.gameMode === "free_roam" && !state.hudHidden;
    if (this.lastEnabled !== showPanel) {
      this.lastEnabled = showPanel;
      this.root.hidden = !showPanel;
      this.root.classList.toggle("is-active", showPanel);
    }

    if (this.chaosBtn) {
      const btnActive = snap.chaosEnabled && state.gameMode === "free_roam";
      this.chaosBtn.classList.toggle("is-active", btnActive);
      this.chaosBtn.setAttribute("aria-pressed", String(btnActive));
    }

    // F-02: Subtle screen edge glow only (no intrusive center speed lines obscuring Pelican!)
    const showEdgeGlow = showPanel && (snap.stage >= 2 || snap.espressoOverdoseRemainingSec > 0);
    if (this.speedLinesEl) {
      this.speedLinesEl.classList.toggle("is-visible", showPanel && snap.stage >= 3);
    }
    if (this.feverBorderEl) {
      this.feverBorderEl.classList.toggle("is-visible", showEdgeGlow);
    }

    if (this.lastStage !== snap.stage) {
      this.lastStage = snap.stage;
      if (this.stageBadge) {
        this.stageBadge.textContent = snap.stageLabel;
        this.stageBadge.setAttribute("data-stage", String(snap.stage));
      }
    }

    if (this.comboEl && this.lastCombo !== snap.combo) {
      this.lastCombo = snap.combo;
      this.comboEl.textContent = snap.combo > 0 ? `${snap.combo} COMBO · x${snap.multiplier}` : `x${snap.multiplier}`;
    }

    if (this.scoreEl && this.lastScore !== snap.score) {
      this.lastScore = snap.score;
      this.scoreEl.textContent = snap.score.toLocaleString("en-US");
    }

    if (this.feverFillEl) {
      this.feverFillEl.style.width = `${Math.min(100, Math.max(0, snap.fever)).toFixed(1)}%`;
    }

    // Context Prompt (`[E] Ride Stan` / `[E] Dismount` / `WATER HELI` / `5x ESPRESSO`)
    let promptText = "";
    let isClickableMountPrompt = false;
    if (showPanel) {
      if (snap.stanMounted) {
        promptText = "[E] 스탠 꼬리 발사 하차! · [Space] 밟기 · [B] 티라노 빔";
        isClickableMountPrompt = true;
      } else if (snap.stanNearPrompt) {
        promptText = "[E] 스탠 T-Rex 아기띠 탑승하기! (클릭 가능)";
        isClickableMountPrompt = true;
      } else if (snap.overwaterHelicopter) {
        promptText = "HELI MODE · [Space] 상승 · [Shift] 물보라 터보";
      } else if (snap.espressoOverdoseRemainingSec > 0) {
        promptText = `ESPRESSO 5X · ${snap.espressoOverdoseRemainingSec.toFixed(1)}s`;
      }
    }
    if (this.promptEl) {
      if (promptText !== this.lastPromptText) {
        this.lastPromptText = promptText;
        this.promptEl.textContent = promptText;
        this.promptEl.hidden = promptText.length === 0;
      }
      if (isClickableMountPrompt !== this.lastPromptClickable) {
        this.lastPromptClickable = isClickableMountPrompt;
        this.promptEl.classList.toggle("is-clickable", isClickableMountPrompt);
      }
    }

    // F-01: Ketchapp Rider-style 2.5x transparent floating typography with map-zone tilt & high-contrast colors
    const zoneKey = this.resolveMapZoneKey(snap);
    const themePool = RIDER_MAP_THEMES[zoneKey] || RIDER_MAP_THEMES.plaza;
    const mapHeadingTiltBias = Math.sin(Number(state.playerHeadingYaw) || 0.0) * 4.5;

    for (let i = 0; i < newPopups.length; i++) {
      const ev = newPopups[i];
      if (this.popupSlots.length > 0 && showPanel) {
        const slot = this.pickTargetSlot();
        const anchorIdx = this.pickPeripheralAnchorIndex(ev.id + this.spawnCounter, zoneKey);
        const anchor = PERIPHERAL_SLOT_ANCHORS[anchorIdx];
        const theme = themePool[(ev.id + anchorIdx) % themePool.length];

        slot.active = true;
        slot.anchorIndex = anchorIdx;
        slot.spawnSeq = this.spawnCounter++;
        slot.ttlSec = Math.min(ev.ttlSec, 1.25);
        slot.titleEl.textContent = ev.text;
        slot.subEl.textContent = ev.subtext;

        slot.el.style.setProperty("--rider-title-color", theme.title);
        slot.el.style.setProperty("--rider-sub-color", theme.sub);
        slot.el.style.setProperty("--rider-glow-color", theme.glow);

        // Position in peripheral safe slot with map-dependent offset & Rider-style diagonal tilt
        slot.el.style.left = anchor.left ?? "auto";
        slot.el.style.right = anchor.right ?? "auto";
        slot.el.style.top = anchor.top ?? "auto";
        slot.el.style.bottom = anchor.bottom ?? "auto";

        const jitterX = (((ev.id * 29) % 37) - 18);
        const jitterY = (((ev.id * 43) % 29) - 14);
        const jitterTilt = (((ev.id * 19) % 11) - 5) * 0.85;
        const finalTiltDeg = (anchor.baseTiltDeg + mapHeadingTiltBias + jitterTilt).toFixed(2);
        const finalSkewDeg = (anchor.skewDeg + jitterTilt * 0.25).toFixed(2);
        slot.el.style.transform = `translate3d(${jitterX}px, ${jitterY}px, 0) rotate(${finalTiltDeg}deg) skewX(${finalSkewDeg}deg)`;

        slot.el.classList.remove("is-hidden");
        slot.el.classList.add("is-pop");
      }
    }
    newPopups.length = 0;

    // Tick active popup lifetimes
    for (let i = 0; i < this.popupSlots.length; i++) {
      const slot = this.popupSlots[i];
      if (!slot.active) continue;
      slot.ttlSec -= dt;
      if (slot.ttlSec <= 0 || !showPanel) {
        slot.active = false;
        slot.el.classList.add("is-hidden");
        slot.el.classList.remove("is-pop");
      }
    }
  }
}
