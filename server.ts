import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-helium';
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB decoded limit

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '12mb' }));

// Explicit CORS allowlist for Capacitor Android WebView + configured origins (no wildcard *)
const DEFAULT_CAPACITOR_ORIGINS = new Set([
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
]);

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'capacitor:') {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return null;
  } catch {
    return null;
  }
}

function buildAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_CAPACITOR_ORIGINS);
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl) {
    const norm = normalizeOrigin(envUrl);
    if (norm) allowed.add(norm);
  }
  const extra = process.env.ALLOWED_ORIGINS?.trim();
  if (extra) {
    for (const part of extra.split(',')) {
      const norm = normalizeOrigin(part);
      if (norm) allowed.add(norm);
    }
  }
  return allowed;
}

const ALLOWED_ORIGINS = buildAllowedOrigins();

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const originHeader = req.get('origin');
  if (!originHeader) {
    // Same-origin non-CORS or server-to-server requests (e.g. curl, health checks)
    next();
    return;
  }

  const normalizedOrigin = normalizeOrigin(originHeader);
  let isSameHost = false;
  if (normalizedOrigin) {
    try {
      const originHost = new URL(normalizedOrigin).host;
      const reqHost = req.get('x-forwarded-host') || req.get('host');
      if (reqHost && originHost === reqHost.split(',')[0].trim()) {
        isSameHost = true;
      }
    } catch {
      // ignore parse failure
    }
  }

  if (normalizedOrigin && (ALLOWED_ORIGINS.has(normalizedOrigin) || isSameHost)) {
    res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
    return;
  }

  res.status(403).json({
    error: `Origin "${originHeader}" is not allowed by server CORS policy.`,
    code: 'CORS_FORBIDDEN',
  });
});

// Shared Gemini client (reads GEMINI_API_KEY exclusively from server environment)
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const PIECE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'Center X coordinate normalized from 0 (left) to 100 (right).' },
    y: { type: 'number', description: 'Center Y coordinate normalized from 0 (top) to 100 (bottom).' },
    radius: { type: 'number', description: 'Approximate disc radius normalized to 0-100 board width (typically 2.2-3.0 for coins, 3.0-4.2 for striker).' },
    confidence: { type: 'number', description: 'Detection confidence between 0 and 1.' },
    note: { type: 'string', description: 'Brief visual cue confirming classification.' },
  },
  required: ['x', 'y', 'radius', 'confidence'],
};

const OPTIONAL_PIECE_SCHEMA = {
  type: 'object',
  properties: {
    found: { type: 'boolean', description: 'True if the object is visibly present on the board.' },
    x: { type: 'number', description: 'Center X coordinate normalized from 0 (left) to 100 (right).' },
    y: { type: 'number', description: 'Center Y coordinate normalized from 0 (top) to 100 (bottom).' },
    radius: { type: 'number', description: 'Approximate disc radius normalized to 0-100 board width.' },
    confidence: { type: 'number', description: 'Detection confidence between 0 and 1.' },
    note: { type: 'string', description: 'Brief visual cue confirming classification.' },
  },
  required: ['found', 'x', 'y', 'radius', 'confidence'],
};

const DETECTION_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    surfaceType: {
      type: 'string',
      enum: ['dark-felt', 'light-wood'],
      description: 'Playing surface visual style: dark-felt (green/slate matte) or light-wood (birch/plywood).',
    },
    boardBounds: {
      type: 'object',
      properties: {
        minX: { type: 'number', description: 'Inner left wall X (0-100).' },
        maxX: { type: 'number', description: 'Inner right wall X (0-100).' },
        minY: { type: 'number', description: 'Inner top wall Y (0-100).' },
        maxY: { type: 'number', description: 'Inner bottom wall Y (0-100).' },
      },
      required: ['minX', 'maxX', 'minY', 'maxY'],
    },
    pockets: {
      type: 'array',
      description: 'All four corner pocket hole centers.',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            enum: ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
          },
          x: { type: 'number', description: 'Pocket center X (0-100).' },
          y: { type: 'number', description: 'Pocket center Y (0-100).' },
          radius: { type: 'number', description: 'Pocket radius (typically 3.5-5.5).' },
          confidence: { type: 'number', description: 'Confidence 0-1.' },
        },
        required: ['id', 'x', 'y', 'radius', 'confidence'],
      },
    },
    striker: OPTIONAL_PIECE_SCHEMA,
    queen: OPTIONAL_PIECE_SCHEMA,
    whiteCoins: {
      type: 'array',
      description: 'Individual white/ivory/light-tan carrom coins (exclude the striker).',
      items: PIECE_ITEM_SCHEMA,
    },
    blackCoins: {
      type: 'array',
      description: 'Individual black/dark-brown carrom coins (exclude pockets and markings).',
      items: PIECE_ITEM_SCHEMA,
    },
    ignoredMarkingsEstimate: {
      type: 'integer',
      description: 'Approximate count of decorative board markings (painted red baseline circles, arrows, center star, powder smudges) ignored.',
    },
    notes: {
      type: 'array',
      items: { type: 'string' },
      description: 'Concise observations about board visibility, glare, or occluded pieces.',
    },
  },
  required: [
    'surfaceType',
    'boardBounds',
    'pockets',
    'striker',
    'queen',
    'whiteCoins',
    'blackCoins',
    'notes',
  ],
};

const SYSTEM_INSTRUCTION = `You are a precision computer-vision analyzer for overhead photographs of carrom boards.
Locate the EXACT visual center of every physical carrom object inside the provided square image using normalized coordinates from 0 to 100 (x=0 left edge, x=100 right edge, y=0 top edge, y=100 bottom edge).

Strict classification rules:
1. Pockets: Locate all 4 corner pocket holes ("top-left", "top-right", "bottom-left", "bottom-right"), whether solid black cavities or woven net pockets.
2. Board bounds: Return the inner playing surface walls (minX, maxX, minY, maxY) excluding the wooden outer frame and any table/floor outside the board.
3. Striker (separate from coins!): There is at most 1 striker. It is noticeably larger in diameter than the coins, often ivory/cream/white with an inner engraved ring or pattern, and frequently rests on or near a baseline. Do NOT list the striker again inside whiteCoins or blackCoins. If no striker is visible, set striker.found = false.
4. Queen (red coin): At most 1 physical red/pink/magenta disc. Do NOT mistake the 8 small painted red circles at the ends of the four baselines or a flat painted center dot for the queen! If no physical queen disc is visible, set queen.found = false.
5. White coins: Every individual white, cream, ivory, or light-tan wooden carrom coin (smaller than the striker). Separate touching coins carefully into distinct centers. Ignore white carrom powder smudges.
6. Black coins: Every individual black or dark charcoal carrom coin. Ignore dark corner pockets, diagonal arrows, shadows, and printed lines.
7. Confidence: Give honest calibrated confidence values (0.50 to 0.99) based on visual clarity, glare, and occlusion.
8. Return strictly valid JSON matching the requested schema.`;

interface ParsedImageInput {
  mimeType: string;
  base64Data: string;
}

function parseImagePayload(body: unknown): ParsedImageInput | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object containing an image.' };
  }
  const payload = body as Record<string, unknown>;

  let mimeType = '';
  let base64Data = '';

  if (typeof payload.imageDataUrl === 'string' && payload.imageDataUrl.trim().length > 0) {
    const raw = payload.imageDataUrl.trim();
    const match = raw.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      return { error: 'Invalid imageDataUrl. Expected a base64 JPG, PNG, or WebP data URL.' };
    }
    mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    base64Data = match[2].replace(/\s+/g, '');
  } else if (typeof payload.imageBase64 === 'string' && typeof payload.mimeType === 'string') {
    const rawMime = payload.mimeType.trim().toLowerCase();
    mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    base64Data = payload.imageBase64.replace(/\s+/g, '');
  } else {
    return { error: 'Provide either imageDataUrl or both imageBase64 and mimeType.' };
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return { error: `Unsupported image MIME type "${mimeType}". Use JPG, PNG, or WebP.` };
  }

  if (!base64Data || !/^[A-Za-z0-9+/]+=*$/.test(base64Data)) {
    return { error: 'Image base64 data is empty or malformed.' };
  }

  const estimatedBytes = Math.floor((base64Data.length * 3) / 4);
  if (estimatedBytes <= 0 || estimatedBytes > MAX_IMAGE_BYTES) {
    return { error: 'Image exceeds the 8 MB server analysis limit. Upload a smaller or resized photo.' };
  }

  return { mimeType, base64Data };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

type PocketId = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

const POCKET_META: Record<PocketId, { label: string; shortLabel: string; defX: number; defY: number }> = {
  'top-left': { label: 'Top Left Pocket', shortLabel: 'TL', defX: 11.4, defY: 11.4 },
  'top-right': { label: 'Top Right Pocket', shortLabel: 'TR', defX: 88.6, defY: 11.4 },
  'bottom-left': { label: 'Bottom Left Pocket', shortLabel: 'BL', defX: 11.4, defY: 88.6 },
  'bottom-right': { label: 'Bottom Right Pocket', shortLabel: 'BR', defX: 88.6, defY: 88.6 },
};

function sanitizeDetectionJson(raw: Record<string, unknown>, imageWidth: number, imageHeight: number) {
  const surfaceType = raw.surfaceType === 'light-wood' ? 'light-wood' : 'dark-felt';

  const rb = (raw.boardBounds && typeof raw.boardBounds === 'object'
    ? raw.boardBounds
    : {}) as Record<string, unknown>;
  const minX = isFiniteNum(rb.minX) ? round1(clamp(rb.minX, 2, 30)) : 7.4;
  const maxX = isFiniteNum(rb.maxX) ? round1(clamp(rb.maxX, 70, 98)) : 92.6;
  const minY = isFiniteNum(rb.minY) ? round1(clamp(rb.minY, 2, 30)) : 7.4;
  const maxY = isFiniteNum(rb.maxY) ? round1(clamp(rb.maxY, 70, 98)) : 92.6;
  const boardBounds = {
    minX: Math.min(minX, 40),
    maxX: Math.max(maxX, 60),
    minY: Math.min(minY, 40),
    maxY: Math.max(maxY, 60),
  };

  const pocketIds: PocketId[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const rawPockets = Array.isArray(raw.pockets) ? raw.pockets : [];
  const pocketMap = new Map<PocketId, Record<string, unknown>>();
  for (const item of rawPockets) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (typeof rec.id === 'string' && pocketIds.includes(rec.id as PocketId)) {
        pocketMap.set(rec.id as PocketId, rec);
      }
    }
  }

  const pockets = pocketIds.map((id) => {
    const meta = POCKET_META[id];
    const rec = pocketMap.get(id);
    if (rec && isFiniteNum(rec.x) && isFiniteNum(rec.y)) {
      return {
        id,
        label: meta.label,
        shortLabel: meta.shortLabel,
        position: { x: round1(clamp(rec.x, 3, 97)), y: round1(clamp(rec.y, 3, 97)) },
        radius: isFiniteNum(rec.radius) ? round1(clamp(rec.radius, 3.0, 6.2)) : 4.2,
        confidence: isFiniteNum(rec.confidence) ? round2(clamp(rec.confidence, 0.2, 0.99)) : 0.85,
        source: 'detected' as const,
      };
    }
    return {
      id,
      label: meta.label,
      shortLabel: meta.shortLabel,
      position: { x: meta.defX, y: meta.defY },
      radius: 4.3,
      confidence: 0,
      source: 'default' as const,
    };
  });

  const makePiece = (
    id: string,
    label: string,
    type: 'striker' | 'queen' | 'white' | 'black',
    rec: Record<string, unknown>,
  ) => {
    if (!isFiniteNum(rec.x) || !isFiniteNum(rec.y)) return null;
    const defaultRadius = type === 'striker' ? 3.45 : 2.55;
    const radius = isFiniteNum(rec.radius)
      ? round1(clamp(rec.radius, type === 'striker' ? 2.8 : 1.8, type === 'striker' ? 4.4 : 3.4))
      : defaultRadius;
    const confidence = isFiniteNum(rec.confidence)
      ? round2(clamp(rec.confidence, 0.2, 0.99))
      : 0.82;
    const note = typeof rec.note === 'string' ? rec.note.trim().slice(0, 120) : undefined;
    return {
      id,
      label,
      type,
      position: { x: round1(clamp(rec.x, 4, 96)), y: round1(clamp(rec.y, 4, 96)) },
      radius,
      source: 'detected' as const,
      confidence,
      verified: false,
      classificationNote: note || `Gemini Vision (${GEMINI_MODEL})`,
    };
  };

  let striker = null;
  if (raw.striker && typeof raw.striker === 'object') {
    const s = raw.striker as Record<string, unknown>;
    if (s.found !== false) {
      striker = makePiece('gem-striker-1', 'Striker', 'striker', s);
    }
  }

  let queen = null;
  if (raw.queen && typeof raw.queen === 'object') {
    const q = raw.queen as Record<string, unknown>;
    if (q.found !== false) {
      queen = makePiece('gem-queen-1', 'Queen', 'queen', q);
    }
  }

  const whiteCoins = (Array.isArray(raw.whiteCoins) ? raw.whiteCoins : [])
    .slice(0, 12)
    .map((item, idx) =>
      item && typeof item === 'object'
        ? makePiece(`gem-white-${idx + 1}`, `White ${idx + 1}`, 'white', item as Record<string, unknown>)
        : null,
    )
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const blackCoins = (Array.isArray(raw.blackCoins) ? raw.blackCoins : [])
    .slice(0, 12)
    .map((item, idx) =>
      item && typeof item === 'object'
        ? makePiece(`gem-black-${idx + 1}`, `Black ${idx + 1}`, 'black', item as Record<string, unknown>)
        : null,
    )
    .filter((p): p is NonNullable<typeof p> => p !== null);

  const coins = [
    ...(queen ? [queen] : []),
    ...whiteCoins,
    ...blackCoins,
  ];
  const pieces = [
    ...(striker ? [striker] : []),
    ...coins,
  ];

  const rawNotes = Array.isArray(raw.notes)
    ? raw.notes.filter((n): n is string => typeof n === 'string' && n.trim().length > 0).slice(0, 6)
    : [];

  const rejectedMarkingsCount = isFiniteNum(raw.ignoredMarkingsEstimate)
    ? Math.max(0, Math.min(40, Math.round(raw.ignoredMarkingsEstimate)))
    : 0;

  return {
    pieces,
    striker,
    coins,
    pockets,
    boardBounds,
    surfaceType,
    rejectedMarkingsCount,
    analyzedAt: new Date().toISOString(),
    imageWidth,
    imageHeight,
    methodName: `Gemini Vision (${GEMINI_MODEL})`,
    model: GEMINI_MODEL,
    boardBackgroundHex: surfaceType === 'light-wood' ? '#d4b483' : '#123e2d',
    notes: rawNotes,
  };
}

function mapGeminiError(err: unknown): { status: number; message: string; code: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const statusHint =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;

  if (/API_KEY_INVALID|invalid api key|PERMISSION_DENIED/i.test(rawMessage) || statusHint === 403 || statusHint === 401) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      message: 'Gemini API key is missing, invalid, or lacks permission. Please check GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|quota|rate limit/i.test(rawMessage) || statusHint === 429) {
    return {
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Gemini API quota or rate limit exceeded. Wait a moment and retry, or switch to the Local detector.',
    };
  }
  if (/NOT_FOUND/i.test(rawMessage) || statusHint === 404) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: `Gemini model "${GEMINI_MODEL}" was not found for this API key.`,
    };
  }
  if (statusHint && statusHint >= 400 && statusHint < 500) {
    return {
      status: statusHint,
      code: 'BAD_REQUEST',
      message: `Gemini Vision rejected the image request: ${rawMessage}`,
    };
  }
  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: `Gemini Vision request failed: ${rawMessage || 'Upstream service error.'}`,
  };
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    model: GEMINI_MODEL,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  });
});

app.post('/api/detect-board', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets (or local .env), or use the Local CV detector fallback.',
      code: 'GEMINI_KEY_MISSING',
    });
    return;
  }

  const parsed = parseImagePayload(req.body);
  if ('error' in parsed) {
    res.status(400).json({ error: parsed.error, code: 'INVALID_IMAGE_INPUT' });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const imageWidth = isFiniteNum(body.imageWidth) && body.imageWidth > 0 ? Math.round(body.imageWidth) : 1024;
  const imageHeight = isFiniteNum(body.imageHeight) && body.imageHeight > 0 ? Math.round(body.imageHeight) : 1024;

  const callGemini = async () =>
    ai.interactions.create({
      model: GEMINI_MODEL,
      system_instruction: SYSTEM_INSTRUCTION,
      input: [
        {
          type: 'image',
          mime_type: parsed.mimeType,
          data: parsed.base64Data,
        },
        {
          type: 'text',
          text: 'Detect the inner playing surface bounds, all 4 corner pocket centers, the striker (separately from coins), the red queen if present, every individual white coin, and every individual black coin. Return normalized 0-100 coordinates and calibrated confidence values.',
        },
      ],
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DETECTION_RESPONSE_SCHEMA,
      },
      store: false,
    });

  try {
    let interaction;
    const callStartedAt = Date.now();
    try {
      interaction = await callGemini();
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      const isTransient = /500|502|503|504|overloaded|timeout|ECONNRESET|fetch failed/i.test(msg);
      const elapsedMs = Date.now() - callStartedAt;
      if (!isTransient || elapsedMs > 25000) throw firstErr;
      await new Promise((r) => setTimeout(r, 700));
      interaction = await callGemini();
    }

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({
        error: 'Gemini Vision returned an empty response for this board image.',
        code: 'EMPTY_RESPONSE',
      });
      return;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawText);
    } catch {
      res.status(502).json({
        error: 'Gemini Vision returned non-JSON output that could not be parsed.',
        code: 'INVALID_JSON',
      });
      return;
    }

    if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
      res.status(502).json({
        error: 'Gemini Vision returned an unexpected response structure.',
        code: 'INVALID_SCHEMA',
      });
      return;
    }

    const result = sanitizeDetectionJson(rawJson as Record<string, unknown>, imageWidth, imageHeight);
    res.json(result);
  } catch (err) {
    const mapped = mapGeminiError(err);
    console.error(`[api/detect-board] ${mapped.code}:`, err instanceof Error ? err.message : err);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
});

// Return JSON 404 for unknown /api/* routes instead of falling through to SPA HTML
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({
    error: 'API endpoint not found.',
    code: 'NOT_FOUND',
  });
});

// Clean JSON responses for malformed request bodies or oversized payloads
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api/')) {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 400;
    if (status === 413) {
      res.status(413).json({
        error: 'Uploaded image payload is too large for analysis. Please use a smaller photo.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Invalid API request.',
      code: 'REQUEST_ERROR',
    });
    return;
  }
  next(err);
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Carrom AI Assistant server running on http://0.0.0.0:${PORT} (Gemini configured: ${Boolean(process.env.GEMINI_API_KEY?.trim())})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Carrom AI Assistant server:', err);
  process.exit(1);
});
