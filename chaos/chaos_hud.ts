import { DEMO_ACTIONS, dispatchAction, state } from "../contract.js";
import type { ChaosSnapshot, MemePopupEvent } from "./types.js";

interface PopupSlot {
  el: HTMLDivElement;
  titleEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  ttlSec: number;
  active: boolean;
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
  private popupCursor = 0;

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
      for (let i = 0; i < 8; i++) {
        const el = document.createElement("div");
        el.className = "chaos-meme-popup is-hidden";
        const titleEl = document.createElement("span");
        titleEl.className = "chaos-meme-title";
        const subEl = document.createElement("span");
        subEl.className = "chaos-meme-sub";
        el.append(titleEl, subEl);
        popupContainer.appendChild(el);
        this.popupSlots.push({ el, titleEl, subEl, ttlSec: 0, active: false });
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

    // Update Stage & Fever Effects
    if (this.lastStage !== snap.stage) {
      this.lastStage = snap.stage;
      if (this.stageBadge) {
        this.stageBadge.textContent = snap.stageLabel;
        this.stageBadge.setAttribute("data-stage", String(snap.stage));
      }
      if (this.speedLinesEl) {
        this.speedLinesEl.classList.toggle("is-visible", showPanel && snap.stage >= 2);
      }
      if (this.feverBorderEl) {
        this.feverBorderEl.classList.toggle("is-visible", showPanel && snap.stage >= 3);
      }
    } else if (!showPanel) {
      if (this.speedLinesEl) this.speedLinesEl.classList.remove("is-visible");
      if (this.feverBorderEl) this.feverBorderEl.classList.remove("is-visible");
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
    if (showPanel) {
      if (snap.stanMounted) {
        promptText = "[E] 스탠 하차 · [Space] 밟기 · [B] 티라노 빔";
      } else if (snap.stanNearPrompt) {
        promptText = "[E] 스탠 T-Rex 탑승하기!";
      } else if (snap.overwaterHelicopter) {
        promptText = "HELI MODE · [Space] 상승 · [Shift] 물보라 터보";
      } else if (snap.espressoOverdoseRemainingSec > 0) {
        promptText = `ESPRESSO 5X · ${snap.espressoOverdoseRemainingSec.toFixed(1)}s`;
      }
    }
    if (this.promptEl && promptText !== this.lastPromptText) {
      this.lastPromptText = promptText;
      this.promptEl.textContent = promptText;
      this.promptEl.hidden = promptText.length === 0;
    }

    // Consume new Meme Popups into preallocated DOM pool
    for (let i = 0; i < newPopups.length; i++) {
      const ev = newPopups[i];
      if (this.popupSlots.length > 0 && showPanel) {
        const slot = this.popupSlots[this.popupCursor];
        this.popupCursor = (this.popupCursor + 1) % this.popupSlots.length;
        slot.active = true;
        slot.ttlSec = ev.ttlSec;
        slot.titleEl.textContent = ev.text;
        slot.subEl.textContent = ev.subtext;
        slot.el.style.borderColor = ev.color;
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
