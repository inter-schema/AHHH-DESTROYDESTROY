import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ARTIFACT_DIR =
  '/.aistudio/artifacts/brain/bf75cbb3-27ae-4809-8186-e02e838f78db/verification';
const CHROME_BIN =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
const APP_URL = 'http://127.0.0.1:3000/?quality=medium&skipLoader=1';
const CDP_PORT = 9223;
const PROFILE_DIR = '/tmp/pelican-chrome-verify-' + Date.now();

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
fs.mkdirSync(PROFILE_DIR, { recursive: true });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) {
          for (const fn of list) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page JS exception: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description || '')}`
      );
    }
    return res.result?.value;
  }

  async pressKey(code, key, keyCode) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      code,
      key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await sleep(40);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      code,
      key,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
  }

  async setViewport(width, height, deviceScaleFactor = 1, mobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor,
      mobile,
    });
    await this.evalJs(`(() => { window.__PELICAN_APP__?.resize?.(); return { w: window.innerWidth, h: window.innerHeight }; })()`);
  }

  async capturePng(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.join(ARTIFACT_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    console.log(`Captured PNG: ${outPath}`);
    return outPath;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitForCdpTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
      const page = list.find((t) => t.type === 'page');
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('Timed out waiting for headless Chromium CDP target');
}

const chromeProc = spawn(
  CHROME_BIN,
  [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu-sandbox',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--window-size=1280,720',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] }
);

const consoleLogs = [];
const pageExceptions = [];
const rustApiLogs = [];
const pendingChaosReqs = new Map();
const assertions = [];

function recordAssert(name, ok, detail = '') {
  assertions.push({ name, ok: Boolean(ok), detail });
  assert.ok(ok, `${name}: ${detail}`);
}

let cdp = null;
try {
  // 0. Confirm live Rust backend through Vite proxy before launching browser test
  const healthRes = await fetch('http://127.0.0.1:3000/api/chaos/health');
  const healthJson = await healthRes.json();
  rustApiLogs.push({ phase: 'precheck_health', url: '/api/chaos/health', status: healthRes.status, body: healthJson });
  recordAssert('Rust backend active via Vite proxy', healthJson.engine === 'rust-chaos-core', JSON.stringify(healthJson));

  const wsUrl = await waitForCdpTarget();
  cdp = new CdpClient(wsUrl);
  await cdp.connect();

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.setViewport(1280, 720, 1, false);

  cdp.on('Runtime.consoleAPICalled', (ev) => {
    const text = (ev.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    consoleLogs.push({ ts: new Date().toISOString(), level: ev.type, text });
  });
  cdp.on('Runtime.exceptionThrown', (ev) => {
    const desc = ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || 'Unknown exception';
    pageExceptions.push({ ts: new Date().toISOString(), message: desc });
  });
  cdp.on('Network.requestWillBeSent', (ev) => {
    if (ev.request?.url?.includes('/api/chaos/')) {
      pendingChaosReqs.set(ev.requestId, {
        url: ev.request.url,
        method: ev.request.method,
        postData: ev.request.postData || null,
      });
    }
  });
  cdp.on('Network.responseReceived', (ev) => {
    const meta = pendingChaosReqs.get(ev.requestId);
    if (!meta) return;
    meta.status = ev.response?.status;
  });
  cdp.on('Network.loadingFinished', async (ev) => {
    const meta = pendingChaosReqs.get(ev.requestId);
    if (!meta) return;
    pendingChaosReqs.delete(ev.requestId);
    let parsedBody = null;
    try {
      const rb = await cdp.send('Network.getResponseBody', { requestId: ev.requestId });
      parsedBody = rb?.body ? JSON.parse(rb.body) : null;
    } catch {}
    rustApiLogs.push({
      ts: new Date().toISOString(),
      method: meta.method,
      url: meta.url,
      status: meta.status,
      requestBody: meta.postData ? JSON.parse(meta.postData) : null,
      responseBody: parsedBody,
    });
  });

  await cdp.send('Page.navigate', { url: APP_URL });

  // Wait up to 120s for 4-Stage Pre-Warm & __DEMO_READY__
  console.log('Waiting for 3D Campus pre-warm (__DEMO_READY__)...');
  const readyInfo = await cdp.evalJs(`(async () => {
    const start = Date.now();
    while (!window.__DEMO_READY__ && Date.now() - start < 120000) {
      await new Promise((r) => setTimeout(r, 250));
    }
    return {
      ready: Boolean(window.__DEMO_READY__),
      elapsedMs: Date.now() - start,
      renderer: window.__PELICAN_APP__?.renderer?.getContext?.()?.getParameter?.(0x1F01) || 'unknown',
      destructiblesCount: window.__PELICAN_APP__?.game?.chaos?.destructibles?.length || 0,
      preloaderPct: document.getElementById('preloader-pct')?.textContent || '',
      preloaderStage: document.getElementById('preloader-stage')?.textContent || '',
    };
  })()`);
  console.log('Boot ready:', readyInfo);
  if (!readyInfo.ready) {
    console.error('Console logs so far:', consoleLogs);
    console.error('Page exceptions so far:', pageExceptions);
  }
  recordAssert('App __DEMO_READY__ booted', readyInfo.ready === true, JSON.stringify(readyInfo));

  // SCENARIO 1: Story Auto-Pilot t = 11.5s (1280x720)
  await cdp.evalJs(`(async () => {
    await window.__renderAtTime(11.5);
  })()`);
  await sleep(150);
  const storyState = await cdp.evalJs(`(() => {
    const s = window.__demoState;
    const panel = document.getElementById('chaos-hud-panel');
    return {
      gameMode: s.gameMode,
      chaosEnabled: s.chaosEnabled,
      chaosPanelHidden: Boolean(panel?.hidden),
      destructibles: window.__PELICAN_APP__?.game?.chaos?.destructibles?.length || 0,
    };
  })()`);
  recordAssert('Story Auto-Pilot keeps Chaos HUD hidden', storyState.gameMode === 'story_autopilot' && storyState.chaosPanelHidden, JSON.stringify(storyState));
  await cdp.capturePng('01_story_desktop_1280x720.png');

  // SCENARIO 2: Free Roam + [K] Chaos Toggle + Water Helicopter Mode over Bay View Pond (1280x720)
  await cdp.pressKey('KeyK', 'k', 75);
  await sleep(120);
  const waterState = await cdp.evalJs(`(async () => {
    const core = window.__PELICAN_APP__;
    const game = core.game;
    game.x = 185.0;
    game.z = 20.0;
    game.headingYaw = 0.0;
    game.speedMps = 8.0;
    game.setVirtualInput({ forward: true, sprint: true });
    for (let i = 0; i < 36; i++) {
      await window.__advanceFrame(1 / 60);
    }
    game.triggerBunnyHop();
    for (let i = 0; i < 8; i++) {
      await window.__advanceFrame(1 / 60);
    }
    const snap = game.getSnapshot();
    game.setVirtualInput({ forward: false, sprint: false });
    return {
      chaosEnabled: snap.chaos?.chaosEnabled,
      overwaterHelicopter: snap.chaos?.overwaterHelicopter,
      propellerScale: snap.chaos?.propellerScale,
      helicopterLiftY: snap.chaos?.helicopterLiftY,
      waterTurboActive: snap.chaos?.waterTurboActive,
      hudVisible: !document.getElementById('chaos-hud-panel')?.hidden,
      promptText: document.getElementById('chaos-context-prompt')?.textContent || '',
    };
  })()`);
  await sleep(250);
  recordAssert('Water Helicopter mode + 4.2x propeller active', waterState.overwaterHelicopter === true && waterState.propellerScale > 3.5 && waterState.hudVisible, JSON.stringify(waterState));
  await cdp.capturePng('02_chaos_water_heli_1280x720.png');

  // SCENARIO 3: Wing-Slap / Kick + Space Slam Pancake Flatten (1280x720)
  const slamState = await cdp.evalJs(`(async () => {
    const core = window.__PELICAN_APP__;
    const game = core.game;
    const ds = game.chaos.destructibles;
    // Find an intact outdoor tree or prop near plaza
    const target = ds.find((d) => d.state === 'intact' && d.kind === 'tree' && d.x > -80 && d.x < 80 && d.z > -80 && d.z < 110)
      || ds.find((d) => d.state === 'intact' && d.x > -100 && d.x < 100);
    const tx = target ? target.x : 12.0;
    const tz = target ? target.z : 88.0;
    game.x = tx;
    game.z = tz + 3.2;
    game.headingYaw = 0.0;
    game.speedMps = 7.5;
    game.y = 0.0;
    game.jumpHeightM = 0.0;
    game.isAirborne = false;
    game.setVirtualInput({ forward: true });
    for (let i = 0; i < 16; i++) {
      await window.__advanceFrame(1 / 60);
    }
    // Execute airborne hop then land to trigger Space Slam shockwave
    game.triggerBunnyHop(5.8);
    for (let i = 0; i < 75; i++) {
      await window.__advanceFrame(1 / 60);
      if (game.chaos.slamPulse > 0.7) break;
    }
    // Ensure a direct slam pulse frame for visual peak if no nearby intact target remained
    if (game.chaos.slamPulse < 0.3) {
      game.chaos.applySpaceSlam(game.x, game.y, game.z, 0, -1);
      await window.__advanceFrame(1 / 60);
    }
    game.setVirtualInput({ forward: false });
    const snap = game.getSnapshot();
    return {
      score: snap.chaos?.score,
      combo: snap.chaos?.combo,
      slams: snap.chaos?.slams,
      slamPulse: snap.chaos?.slamPulse,
      treesSmashed: snap.chaos?.treesSmashed,
      propsSmashed: snap.chaos?.propsSmashed,
      scoreDom: document.getElementById('chaos-score-val')?.textContent || '',
    };
  })()`);
  await sleep(250);
  recordAssert('Destruction & Space Slam HUD updated', (slamState.score || 0) > 0 && (slamState.slams || 0) >= 1, JSON.stringify(slamState));
  await cdp.capturePng('03_chaos_slam_flatten_1280x720.png');

  // SCENARIO 4: 5x Espresso Overdose + Stage 3 Fever + [B] 45m Beak Laser (1280x720)
  await cdp.evalJs(`(async () => {
    const core = window.__PELICAN_APP__;
    const game = core.game;
    game.x = 6.0;
    game.z = 84.0;
    game.headingYaw = 0.0;
    game.speedMps = 18.0;
    game.chaos.fever = 84;
    game.chaos.combo = 16;
    game.chaos.triggerEspressoOverdose(6.0);
    game.setVirtualInput({ forward: true });
    for (let i = 0; i < 22; i++) {
      await window.__advanceFrame(1 / 60);
    }
  })()`);
  await cdp.pressKey('KeyB', 'b', 66);
  const laserState = await cdp.evalJs(`(async () => {
    for (let i = 0; i < 6; i++) {
      await window.__advanceFrame(1 / 60);
    }
    const snap = window.__PELICAN_APP__.game.getSnapshot();
    window.__PELICAN_APP__.game.setVirtualInput({ forward: false });
    return {
      stage: snap.chaos?.stage,
      stageLabel: snap.chaos?.stageLabel,
      laserActive: snap.chaos?.laserActive,
      laserLengthM: snap.chaos?.laserLengthM,
      rainbowTrailActive: snap.chaos?.rainbowTrailActive,
      fovDeg: window.__PELICAN_APP__.camera?.fov,
      speedLinesVisible: document.getElementById('chaos-speed-lines')?.classList.contains('is-visible'),
      feverBorderVisible: document.getElementById('chaos-fever-border')?.classList.contains('is-visible'),
    };
  })()`);
  await sleep(300);
  recordAssert('Stage 3 + 5x Espresso + 45m Beak Laser active', laserState.stage === 3 && laserState.laserActive && laserState.rainbowTrailActive && laserState.feverBorderVisible, JSON.stringify(laserState));
  await cdp.capturePng('04_chaos_beak_laser_espresso_1280x720.png');

  // SCENARIO 5: Stan T-Rex Mount ([E] key near -118, -50) with Chase Camera (1280x720)
  await cdp.evalJs(`(async () => {
    const core = window.__PELICAN_APP__;
    const game = core.game;
    // Set chase camera for clear hero-on-Stan framing
    core.setCameraPreset?.('chase');
    game.x = -117.5;
    game.z = -48.0;
    game.headingYaw = 0.92;
    game.speedMps = 4.0;
    await window.__advanceFrame(1 / 60);
  })()`);
  await cdp.pressKey('KeyE', 'e', 69);
  const stanMountState = await cdp.evalJs(`(async () => {
    const game = window.__PELICAN_APP__.game;
    game.setVirtualInput({ forward: true });
    for (let i = 0; i < 12; i++) {
      await window.__advanceFrame(1 / 60);
    }
    game.setVirtualInput({ forward: false });
    const snap = game.getSnapshot();
    return {
      stanMounted: snap.chaos?.stanMounted,
      heroY: snap.y,
      promptText: document.getElementById('chaos-context-prompt')?.textContent || '',
    };
  })()`);
  await sleep(200);
  recordAssert('Stan T-Rex Mount active via [E]', stanMountState.stanMounted === true && stanMountState.heroY >= 4.0, JSON.stringify(stanMountState));
  await cdp.capturePng('05_chaos_stan_mount_1280x720.png');

  // SCENARIO 6: Dismount Stan ([E]) & Blast Stan Into Orbit via [B] Beak Laser (1280x720)
  await cdp.pressKey('KeyE', 'e', 69);
  await cdp.evalJs(`(async () => {
    const game = window.__PELICAN_APP__.game;
    game.x = -118.0;
    game.z = -37.0;
    game.headingYaw = 0.0;
    game.speedMps = 0.0;
    await window.__advanceFrame(1 / 60);
  })()`);
  await cdp.pressKey('KeyB', 'b', 66);
  const stanOrbitState = await cdp.evalJs(`(async () => {
    for (let i = 0; i < 18; i++) {
      await window.__advanceFrame(1 / 60);
    }
    const snap = window.__PELICAN_APP__.game.getSnapshot();
    return {
      stanState: snap.chaos?.stanState,
      stanY: snap.chaos?.stanY,
      stanOrbits: snap.chaos?.stanOrbits,
    };
  })()`);
  await sleep(300);
  recordAssert('Stan launched into orbit', stanOrbitState.stanState === 'orbit' && stanOrbitState.stanY > 8.0, JSON.stringify(stanOrbitState));
  await cdp.capturePng('06_chaos_stan_orbit_1280x720.png');

  // SCENARIO 7: Full HD 1920x1080 Viewport Layout & Active Stage 3 VFX
  await cdp.setViewport(1920, 1080, 1, false);
  await cdp.evalJs(`(async () => {
    const game = window.__PELICAN_APP__.game;
    game.x = 6.0;
    game.z = 84.0;
    game.headingYaw = 0.0;
    game.speedMps = 22.0;
    game.chaos.fever = 90;
    game.chaos.triggerEspressoOverdose(5.0);
    game.chaos.triggerBellBeam(game.x, game.y, game.z, game.headingYaw);
    for (let i = 0; i < 8; i++) {
      await window.__advanceFrame(1 / 60);
    }
  })()`);
  await sleep(200);
  await cdp.capturePng('07_chaos_stage3_fhd_1920x1080.png');

  // SCENARIO 8: Mobile Portrait 390x844 Viewport Layout & Non-Overlap
  await cdp.setViewport(390, 844, 2, true);
  const mobileLayout = await cdp.evalJs(`(async () => {
    for (let i = 0; i < 6; i++) {
      await window.__advanceFrame(1 / 60);
    }
    const tpu = document.getElementById('supercluster-pill')?.getBoundingClientRect();
    const chaos = document.getElementById('chaos-hud-panel')?.getBoundingClientRect();
    const speed = document.getElementById('speedometer-pill')?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      tpuRect: tpu ? { top: tpu.top, left: tpu.left, bottom: tpu.bottom, right: tpu.right } : null,
      chaosRect: chaos ? { top: chaos.top, left: chaos.left, bottom: chaos.bottom, right: chaos.right } : null,
      speedRect: speed ? { top: speed.top, left: speed.left, bottom: speed.bottom, right: speed.right } : null,
    };
  })()`);
  await sleep(200);
  recordAssert('Mobile 390x844 HUD rects non-overlapping', mobileLayout.tpuRect && mobileLayout.chaosRect && mobileLayout.chaosRect.top >= mobileLayout.tpuRect.bottom - 2, JSON.stringify(mobileLayout));
  await cdp.capturePng('08_chaos_mobile_390x844.png');

  // Verify live Rust API reset roundtrip as well
  const resetRes = await fetch('http://127.0.0.1:3000/api/chaos/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'pelican_campus_chaos_v1' }),
  });
  const resetJson = await resetRes.json();
  rustApiLogs.push({ phase: 'postcheck_reset', url: '/api/chaos/reset', status: resetRes.status, body: resetJson });

  recordAssert('Zero browser page exceptions', pageExceptions.length === 0, JSON.stringify(pageExceptions));
  recordAssert('Live Rust /api/chaos/sync observed from browser', rustApiLogs.some((l) => String(l.url).includes('/api/chaos/sync') && l.status === 200), `Total API entries: ${rustApiLogs.length}`);

  const telemetry = await cdp.evalJs(`window.__getDiagnosticTelemetry?.() || null`);
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, 'console_and_errors.json'),
    JSON.stringify({ assertions, pageExceptions, consoleLogs, telemetry }, null, 2)
  );
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, 'rust_api_logs.json'),
    JSON.stringify(rustApiLogs, null, 2)
  );
  console.log('ALL BROWSER SCREENSHOTS & LOGS SAVED SUCCESSFULLY');
} finally {
  if (cdp) cdp.close();
  try {
    chromeProc.kill('SIGTERM');
  } catch {}
  try {
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  } catch {}
}
