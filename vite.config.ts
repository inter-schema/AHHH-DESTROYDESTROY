import { defineConfig, type Plugin, type Connect } from 'vite';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

function hoistImportmapsFirst(html: string): string {
  const importmapRe = /<script\b[^>]*\btype\s*=\s*['"]importmap['"][^>]*>[\s\S]*?<\/script>/gi;
  const blocks: string[] = [];
  const stripped = html.replace(importmapRe, (m) => {
    blocks.push(m);
    return '';
  });
  if (blocks.length === 0) return html;
  const headMatch = /<head\b[^>]*>/i.exec(stripped);
  if (!headMatch) {
    return blocks.join('\n') + '\n' + stripped;
  }
  const insertPos = headMatch.index + headMatch[0].length;
  return (
    stripped.slice(0, insertPos) +
    '\n  ' +
    blocks.join('\n  ') +
    stripped.slice(insertPos)
  );
}

function stripImportmapsForBundle(html: string): string {
  const importmapRe = /<script\b[^>]*\btype\s*=\s*['"]importmap['"][^>]*>[\s\S]*?<\/script>\s*/gi;
  return html.replace(importmapRe, '');
}

function pelicanGstaticAssetsPlugin(): Plugin {
  let isBuild = false;
  return {
    name: 'pelican-gstatic-assets',
    configResolved(config) {
      isBuild = config.command === 'build';
    },
    transformIndexHtml: {
      order: 'post',
      handler(html: string) {
        return isBuild ? stripImportmapsForBundle(html) : hoistImportmapsFirst(html);
      },
    },
  };
}

interface ChaosEventInput {
  kind: string;
  targetKind: string;
  count: number;
  speedMps: number;
  overWater: boolean;
  stanMounted: boolean;
  espressoActive: boolean;
}

interface ChaosSyncRequest {
  sessionId: string;
  chaosEnabled: boolean;
  dtSec: number;
  speedMps: number;
  overWater: boolean;
  stanMounted: boolean;
  espressoActive: boolean;
  events: ChaosEventInput[];
}

interface ChaosSessionState {
  sessionId: string;
  chaosEnabled: boolean;
  stage: number;
  combo: number;
  maxCombo: number;
  score: number;
  fever: number;
  comboTimerSec: number;
  treesSmashed: number;
  propsSmashed: number;
  waymosSmashed: number;
  slams: number;
  lasersFired: number;
  stanOrbits: number;
  latestBanner: string | null;
}

function createChaosSession(sessionId: string): ChaosSessionState {
  return {
    sessionId,
    chaosEnabled: false,
    stage: 0,
    combo: 0,
    maxCombo: 0,
    score: 0,
    fever: 0,
    comboTimerSec: 0,
    treesSmashed: 0,
    propsSmashed: 0,
    waymosSmashed: 0,
    slams: 0,
    lasersFired: 0,
    stanOrbits: 0,
    latestBanner: null,
  };
}

function stageLabelFor(stage: number): string {
  switch (stage) {
    case 1:
      return '1단계 · 각성';
    case 2:
      return '2단계 · 뇌절 가속';
    case 3:
      return '3단계 · 쌈@뽕 FEVER';
    default:
      return 'CALM';
  }
}

function multiplierFor(stage: number): number {
  switch (stage) {
    case 3:
      return 5;
    case 2:
      return 3;
    case 1:
      return 2;
    default:
      return 1;
  }
}

function computeStageFor(s: ChaosSessionState): number {
  if (!s.chaosEnabled) return 0;
  if (s.fever >= 78 || s.combo >= 15) return 3;
  if (s.fever >= 40 || s.combo >= 7) return 2;
  return 1;
}

function serializeChaosSession(s: ChaosSessionState) {
  return {
    sessionId: s.sessionId,
    chaosEnabled: s.chaosEnabled,
    stage: s.stage,
    stageLabel: stageLabelFor(s.stage),
    combo: s.combo,
    maxCombo: s.maxCombo,
    score: Math.round(s.score),
    fever: Math.round(s.fever * 100) / 100,
    comboTimerSec: Math.round(s.comboTimerSec * 100) / 100,
    multiplier: multiplierFor(s.stage),
    treesSmashed: s.treesSmashed,
    propsSmashed: s.propsSmashed,
    waymosSmashed: s.waymosSmashed,
    slams: s.slams,
    lasersFired: s.lasersFired,
    stanOrbits: s.stanOrbits,
    latestBanner: s.latestBanner,
  };
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const payload = JSON.stringify(data);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.end(payload);
}

function forwardToRustBackend(
  path: string,
  method: string,
  bodyStr?: string
): Promise<{ statusCode: number; body: string } | null> {
  return new Promise((resolve) => {
    const port = Number(process.env.CHAOS_PORT || 3001);
    const payload = bodyStr ?? '';
    const headers: Record<string, string | number> = {};
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers,
        timeout: 600,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 200,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    if (method === 'POST' && payload.length > 0) {
      req.write(payload);
    }
    req.end();
  });
}

function attachChaosRoutes(middlewares: Connect.Server): void {
  const sessions = new Map<string, ChaosSessionState>();

  middlewares.use('/api/chaos/health', async (_req, res) => {
    const proxied = await forwardToRustBackend('/api/chaos/health', 'GET');
    if (proxied) {
      res.statusCode = proxied.statusCode;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(proxied.body);
      return;
    }
    sendJson(res, 200, {
      status: 'ok',
      engine: 'rust-chaos-core-parity',
      version: '0.1.0',
    });
  });

  middlewares.use('/api/chaos/reset', async (req, res, next) => {
    if (req.method !== 'POST') {
      next();
      return;
    }
    const body = await readJsonBody(req);
    const rawStr = JSON.stringify(body);
    const proxied = await forwardToRustBackend('/api/chaos/reset', 'POST', rawStr);
    if (proxied) {
      res.statusCode = proxied.statusCode;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(proxied.body);
      return;
    }
    const sid = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : 'default';
    const fresh = createChaosSession(sid);
    sessions.set(sid, fresh);
    sendJson(res, 200, serializeChaosSession(fresh));
  });

  middlewares.use('/api/chaos/sync', async (req, res, next) => {
    if (req.method !== 'POST') {
      next();
      return;
    }
    const raw = await readJsonBody(req);
    const proxied = await forwardToRustBackend('/api/chaos/sync', 'POST', JSON.stringify(raw));
    if (proxied) {
      res.statusCode = proxied.statusCode;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(proxied.body);
      return;
    }
    const sid = typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : 'default';
    const input: ChaosSyncRequest = {
      sessionId: sid,
      chaosEnabled: raw.chaosEnabled !== false,
      dtSec: Math.max(0, Math.min(1, Number(raw.dtSec) || 1 / 60)),
      speedMps: Number(raw.speedMps) || 0,
      overWater: Boolean(raw.overWater),
      stanMounted: Boolean(raw.stanMounted),
      espressoActive: Boolean(raw.espressoActive),
      events: Array.isArray(raw.events) ? (raw.events as ChaosEventInput[]) : [],
    };

    let s = sessions.get(sid);
    if (!s) {
      s = createChaosSession(sid);
      sessions.set(sid, s);
    }

    s.chaosEnabled = input.chaosEnabled;
    const dt = input.dtSec;

    if (!s.chaosEnabled) {
      s.stage = 0;
      s.combo = 0;
      s.comboTimerSec = 0;
      s.fever = Math.max(0, s.fever - dt * 20);
      s.latestBanner = null;
      sendJson(res, 200, serializeChaosSession(s));
      return;
    }

    if (s.comboTimerSec > 0) {
      s.comboTimerSec = Math.max(0, s.comboTimerSec - dt);
      if (s.comboTimerSec <= 0) {
        s.combo = 0;
      }
    }

    const drain = input.espressoActive || input.overWater || input.stanMounted ? 1.5 : 4.5;
    s.fever = Math.max(0, s.fever - dt * drain);

    if (input.overWater && input.speedMps > 9.0) {
      s.fever = Math.min(100, s.fever + dt * 8.0);
      s.score += Math.floor(dt * 120);
    }
    if (input.espressoActive && input.speedMps > 16.0) {
      s.fever = Math.min(100, s.fever + dt * 10.0);
      s.score += Math.floor(dt * 220);
    }

    const prevStage = s.stage;
    let banner: string | null = null;

    for (const ev of input.events) {
      const cnt = Math.max(1, Math.floor(Number(ev.count) || 1));
      if (
        ev.kind === 'wing_slap' ||
        ev.kind === 'kick' ||
        ev.kind === 'flatten' ||
        ev.kind === 'laser_hit' ||
        ev.kind === 'stan_stomp'
      ) {
        s.combo += cnt;
        s.maxCombo = Math.max(s.maxCombo, s.combo);
        s.comboTimerSec = 4.6;

        const basePts =
          ev.targetKind === 'waymo_moving' || ev.targetKind === 'waymo_parked'
            ? 450
            : ev.targetKind === 'tree'
              ? 240
              : ev.targetKind === 'dessert' || ev.targetKind === 'pinwheel'
                ? 300
                : 180;
        const kindMult =
          ev.kind === 'flatten' ? 2 : ev.kind === 'laser_hit' ? 2 : ev.kind === 'stan_stomp' ? 3 : 1;
        s.score += basePts * kindMult * multiplierFor(s.stage) * cnt;

        const feverGain =
          ev.kind === 'flatten'
            ? 7.5 * cnt
            : ev.kind === 'laser_hit'
              ? 6.0 * cnt
              : ev.kind === 'stan_stomp'
                ? 9.0 * cnt
                : 5.5 * cnt;
        s.fever = Math.min(100, s.fever + feverGain);

        if (ev.targetKind === 'tree') s.treesSmashed += cnt;
        else if (ev.targetKind === 'waymo_moving' || ev.targetKind === 'waymo_parked')
          s.waymosSmashed += cnt;
        else s.propsSmashed += cnt;

        if (ev.kind === 'flatten') {
          s.slams += 1;
          banner = '호떡 완료!';
        } else if (ev.kind === 'wing_slap') {
          banner = '날개 싸대기!';
        } else if (ev.kind === 'kick') {
          banner = '발차기 컷!';
        }
      } else if (ev.kind === 'laser_fire') {
        s.lasersFired += 1;
        s.fever = Math.min(100, s.fever + 6.0);
        s.score += 250;
        banner = '야르~ LASER!';
      } else if (ev.kind === 'espresso_overdose') {
        s.fever = Math.min(100, s.fever + 18.0);
        s.score += 500;
        s.comboTimerSec = Math.max(s.comboTimerSec, 4.6);
        banner = '에스프레소 치사량!';
      } else if (ev.kind === 'stan_orbit') {
        s.stanOrbits += 1;
        s.combo += 3;
        s.maxCombo = Math.max(s.maxCombo, s.combo);
        s.comboTimerSec = 5.2;
        s.fever = Math.min(100, s.fever + 32.0);
        s.score += 2500 * multiplierFor(s.stage);
        banner = 'STAN TO THE MOON!';
      } else if (ev.kind === 'water_heli_enter') {
        s.fever = Math.min(100, s.fever + 8.0);
        banner = '물 위 프로펠러 풀가동!';
      }
    }

    s.stage = computeStageFor(s);
    if (s.stage > prevStage && s.stage === 3) banner = '쌈@뽕 OVERDRIVE!';
    else if (s.stage > prevStage && s.stage === 2 && !banner) banner = '2단계 뇌절 가속!';
    else if (s.stage > prevStage && s.stage === 1 && !banner) banner = '1단계 각성!';
    s.latestBanner = banner;

    sendJson(res, 200, serializeChaosSession(s));
  });
}

function chaosApiMiddlewarePlugin(): Plugin {
  return {
    name: 'chaos-api-middleware',
    configureServer(server) {
      attachChaosRoutes(server.middlewares);
    },
    configurePreviewServer(server) {
      attachChaosRoutes(server.middlewares);
    },
  };
}

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      three: fileURLToPath(new URL('./vendor/three.module.js', import.meta.url)),
    },
  },
  plugins: [pelicanGstaticAssetsPlugin(), chaosApiMiddlewarePlugin()],
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  build: {
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 6000,
  },
});
