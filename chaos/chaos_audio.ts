import type { ChaosAudioCue, ChaosSnapshot } from "./types.js";

export interface GameAudioAdapter {
  ctx: AudioContext | null;
  preMasterGain: GainNode | null;
  noiseBuffer: AudioBuffer | null;
  enabled: boolean;
}

const MIN_VAL = 0.0001;

export class ChaosAudioEngine {
  private readonly host: GameAudioAdapter;
  private heliPulseAccumSec = 0;

  constructor(host: GameAudioAdapter) {
    this.host = host;
  }

  public update(dt: number, snap: ChaosSnapshot, cues: ChaosAudioCue[]): void {
    const ctx = this.host.ctx;
    const bus = this.host.preMasterGain;
    if (!ctx || !bus || !this.host.enabled || ctx.state !== "running") {
      cues.length = 0;
      return;
    }

    // Continuous water helicopter rotor chop pulse while over water
    if (snap.chaosEnabled && snap.overwaterHelicopter) {
      const intervalSec = snap.waterTurboActive ? 0.055 : 0.075;
      this.heliPulseAccumSec += dt;
      if (this.heliPulseAccumSec >= intervalSec) {
        this.heliPulseAccumSec = 0;
        this.playRotorChop(ctx, bus, snap.waterTurboActive ? 0.24 : 0.16);
      }
    } else {
      this.heliPulseAccumSec = 0;
    }

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      this.dispatchCue(ctx, bus, cue);
    }
    cues.length = 0;
  }

  private dispatchCue(ctx: AudioContext, bus: GainNode, cue: ChaosAudioCue): void {
    switch (cue.kind) {
      case "wing_slap":
        this.playSlap(ctx, bus, 0.32 * cue.intensity);
        break;
      case "kick":
        this.playKick(ctx, bus, 0.36 * cue.intensity);
        break;
      case "slam_flatten":
        this.playSlamSquish(ctx, bus, 0.42 * cue.intensity);
        break;
      case "mega_honk_laser":
        this.playMegaHonkLaser(ctx, bus, 0.46 * cue.intensity);
        break;
      case "espresso_overdose":
        this.playEspressoOverdose(ctx, bus);
        break;
      case "stan_stomp":
        this.playStanStomp(ctx, bus, 0.44 * cue.intensity);
        break;
      case "stan_orbit":
        this.playStanOrbit(ctx, bus);
        break;
      case "water_heli_enter":
        this.playVortexSplash(ctx, bus);
        break;
      case "stage_up":
        this.playStageFanfare(ctx, bus, cue.stage);
        break;
    }
  }

  private playRotorChop(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(115, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.045);

    gain.gain.setValueAtTime(MIN_VAL, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.048);

    osc.connect(gain);
    gain.connect(bus);
    osc.start(t);
    osc.stop(t + 0.052);
  }

  private playVortexSplash(ctx: AudioContext, bus: GainNode): void {
    if (!this.host.noiseBuffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.host.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(520, t);
    filter.frequency.exponentialRampToValueAtTime(1850, t + 0.32);
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(MIN_VAL, t);
    gain.gain.linearRampToValueAtTime(0.32, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.36);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(bus);
    src.start(t);
    src.stop(t + 0.38);
  }

  private playSlap(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    if (this.host.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.host.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2400, t);
      filter.frequency.exponentialRampToValueAtTime(680, t + 0.14);
      const g = ctx.createGain();
      g.gain.setValueAtTime(MIN_VAL, t);
      g.gain.linearRampToValueAtTime(level, t + 0.006);
      g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.15);
      src.connect(filter);
      filter.connect(g);
      g.connect(bus);
      src.start(t);
      src.stop(t + 0.16);
    }
  }

  private playKick(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(52, t + 0.18);
    g.gain.setValueAtTime(MIN_VAL, t);
    g.gain.linearRampToValueAtTime(level, t + 0.008);
    g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.2);
    osc.connect(g);
    g.connect(bus);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  private playSlamSquish(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.32);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(980, t);
    lp.frequency.exponentialRampToValueAtTime(160, t + 0.32);

    g.gain.setValueAtTime(MIN_VAL, t);
    g.gain.linearRampToValueAtTime(level, t + 0.01);
    g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.34);

    osc.connect(lp);
    lp.connect(g);
    g.connect(bus);
    osc.start(t);
    osc.stop(t + 0.36);
  }

  private playMegaHonkLaser(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    const freqs = [220, 330, 587.33];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = i === 2 ? "square" : "sawtooth";
      osc.frequency.setValueAtTime(freqs[i], t);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 2.1, t + 0.14);
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.45, t + 0.72);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(3400, t);

      g.gain.setValueAtTime(MIN_VAL, t);
      g.gain.linearRampToValueAtTime(level * 0.45, t + 0.012);
      g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.75);

      osc.connect(lp);
      lp.connect(g);
      g.connect(bus);
      osc.start(t);
      osc.stop(t + 0.78);
    }
  }

  private playEspressoOverdose(ctx: AudioContext, bus: GainNode): void {
    const t = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    for (let i = 0; i < notes.length; i++) {
      const st = t + i * 0.045;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(notes[i], st);
      g.gain.setValueAtTime(MIN_VAL, st);
      g.gain.linearRampToValueAtTime(0.22, st + 0.008);
      g.gain.exponentialRampToValueAtTime(MIN_VAL, st + 0.26);
      osc.connect(g);
      g.connect(bus);
      osc.start(st);
      osc.stop(st + 0.28);
    }
  }

  private playStanStomp(ctx: AudioContext, bus: GainNode, level: number): void {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(92, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.24);
    g.gain.setValueAtTime(MIN_VAL, t);
    g.gain.linearRampToValueAtTime(level, t + 0.009);
    g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 0.26);
    osc.connect(g);
    g.connect(bus);
    osc.start(t);
    osc.stop(t + 0.28);
  }

  private playStanOrbit(ctx: AudioContext, bus: GainNode): void {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(1920, t + 0.95);
    g.gain.setValueAtTime(MIN_VAL, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.03);
    g.gain.exponentialRampToValueAtTime(MIN_VAL, t + 1.05);
    osc.connect(g);
    g.connect(bus);
    osc.start(t);
    osc.stop(t + 1.1);

    // Classic anime twinkle star ding at apex
    const ding = ctx.createOscillator();
    const dg = ctx.createGain();
    const dt0 = t + 1.35;
    ding.type = "sine";
    ding.frequency.setValueAtTime(2637.02, dt0);
    dg.gain.setValueAtTime(MIN_VAL, dt0);
    dg.gain.linearRampToValueAtTime(0.26, dt0 + 0.01);
    dg.gain.exponentialRampToValueAtTime(MIN_VAL, dt0 + 0.45);
    ding.connect(dg);
    dg.connect(bus);
    ding.start(dt0);
    ding.stop(dt0 + 0.48);
  }

  private playStageFanfare(ctx: AudioContext, bus: GainNode, stage: number): void {
    const t = ctx.currentTime;
    const base = stage === 3 ? 659.25 : stage === 2 ? 587.33 : 523.25;
    const ratios = [1, 1.25, 1.5, 2.0];
    for (let i = 0; i < ratios.length; i++) {
      const st = t + i * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(base * ratios[i], st);
      g.gain.setValueAtTime(MIN_VAL, st);
      g.gain.linearRampToValueAtTime(0.2, st + 0.01);
      g.gain.exponentialRampToValueAtTime(MIN_VAL, st + 0.25);
      osc.connect(g);
      g.connect(bus);
      osc.start(st);
      osc.stop(st + 0.27);
    }
  }
}
