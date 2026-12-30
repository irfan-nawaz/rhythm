import { z } from 'zod';

// Local development reads backend/.env. In production, configuration comes from
// real environment variables (Kubernetes, systemd, docker run -e ...), never a file.
if (process.env.NODE_ENV !== 'production') {
  try {
    process.loadEnvFile('.env');
  } catch {
    // No .env file: the defaults below are meant for local development.
  }
}

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true' || v === '1'));

const int = (fallback: number) => z.coerce.number().int().nonnegative().default(fallback);

// An http(s) URL, or nothing: an empty value (NTFY_URL=) counts as not set.
const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.url({ protocol: /^https?$/ }).optional());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SERVICE_NAME: z.string().optional(),

  HOST: z.string().default('0.0.0.0'),
  PORT: int(4000),
  METRICS_PORT: z.coerce.number().int().positive().optional(),

  DATABASE_URL: z.string().default('postgres://rhythm:rhythm@localhost:5432/rhythm'),
  DB_POOL_MAX: int(10),
  DB_PREPARE: flag(true),

  CACHE_URL: z.string().default('redis://localhost:6379'),
  QUEUE_URL: z.string().default('redis://localhost:6380'),

  APP_URL: z.string().default('http://localhost:3000'),
  COOKIE_SECURE: flag(false),
  SESSION_TTL_DAYS: int(30),
  TRUST_PROXY: z.string().default('false'),

  RATE_LIMIT_MAX: int(300),
  RATE_LIMIT_AUTH_MAX: int(10),

  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Rhythm <no-reply@rhythm.local>'),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@rhythm.local'),
  // Allow webhooks to private addresses (192.168.x.x, 10.x.x.x, localhost), for
  // example a Home Assistant on your LAN. Off in production unless you set it.
  WEBHOOK_ALLOW_PRIVATE: z.enum(['true', 'false', '1', '0']).optional(),
  // ntfy (https://ntfy.sh): reminders in the ntfy app. Rhythm is only a client:
  // the server runs on its own and can be shared with other apps, or be ntfy.sh.
  // NTFY_URL is where the worker publishes; NTFY_PUBLIC_URL is the address
  // phones subscribe to, if that's different (an internal hostname, say).
  NTFY_URL: optionalUrl,
  NTFY_PUBLIC_URL: optionalUrl,
  // Rhythm's access token on that server, allowed to publish to NTFY_TOPIC_PREFIX*.
  NTFY_TOKEN: z.string().optional(),
  // Each person's topic is this prefix plus 24 random characters.
  NTFY_TOPIC_PREFIX: z
    .string()
    .regex(/^[-_A-Za-z0-9]{0,40}$/, 'letters, digits, - and _ only, at most 40')
    .default('rhythm-'),

  // Ask Rhythm, the assistant. Either a model on your own Ollama server
  // (OLLAMA_URL), or a Claude model such as claude-haiku-5-5, which needs
  // ANTHROPIC_API_KEY, costs money and sends what people ask to Anthropic.
  // Empty turns the assistant off. In development it's on, with Ollama on this
  // machine; in production it's off until you name a model.
  ASSISTANT_MODEL: z.string().trim().optional(),
  // Answers when the first can't: switched off, too slow, broken. Either kind.
  // A Claude model behind a private one means that questions do leave your
  // machines while the private one is down; the app then says so.
  ASSISTANT_FALLBACK_MODEL: z.string().trim().optional(),
  OLLAMA_URL: optionalUrl,
  ANTHROPIC_API_KEY: z.string().optional(),
  // Answers worked on at once, by all workers together. One graphics card does one at a time.
  ASSISTANT_CONCURRENCY: z.coerce.number().int().positive().default(1),
  // Questions per person per day: a brake on cost, and on one person keeping the card busy.
  ASSISTANT_DAILY_LIMIT: z.coerce.number().int().positive().default(100),

  // Other AI apps can sign in to Rhythm (MCP). After "Allow", people are only
  // ever sent back to one of these addresses, or to an app on their own computer.
  OAUTH_REDIRECT_HOSTS: z.string().default('claude.ai,claude.com'),

  WORKER_CONCURRENCY: int(10),
  SCHEDULER_INTERVAL_MS: int(30_000),
  SCHEDULER_BATCH_SIZE: int(500),
  NOTIFY_MAX_LATENESS_MINUTES: int(180),

  SHUTDOWN_DELAY_MS: z.coerce.number().int().nonnegative().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
  console.error(`Invalid configuration:\n${lines.join('\n')}`);
  process.exit(1);
}
const env = parsed.data;

// In production a missing URL must stop the process, not silently fall back to localhost.
if (env.NODE_ENV === 'production') {
  const missing = ['DATABASE_URL', 'CACHE_URL', 'QUEUE_URL', 'APP_URL'].filter((key) => !process.env[key]);
  if (missing.length > 0) {
    console.error(`Missing required configuration: ${missing.join(', ')}`);
    process.exit(1);
  }
}

/** Models by this name are Anthropic's; every other one runs on your own Ollama server. */
export const isClaude = (model: string) => model.startsWith('claude-');
const assistantModel = env.ASSISTANT_MODEL ?? (env.NODE_ENV === 'production' ? '' : 'qwen3.5:4b-q4_K_M');
const fallbackModel = env.ASSISTANT_FALLBACK_MODEL && env.ASSISTANT_FALLBACK_MODEL !== assistantModel ? env.ASSISTANT_FALLBACK_MODEL : null;
if (assistantModel) {
  for (const [name, model] of [['ASSISTANT_MODEL', assistantModel], ['ASSISTANT_FALLBACK_MODEL', fallbackModel]] as const) {
    if (!model) continue;
    const missing = isClaude(model) ? !env.ANTHROPIC_API_KEY && 'ANTHROPIC_API_KEY' : !env.OLLAMA_URL && env.NODE_ENV === 'production' && 'OLLAMA_URL, the address of your Ollama server';
    if (!missing) continue;
    console.error(`${name} is ${model}, which needs ${missing}`);
    process.exit(1);
  }
}

/** Which process this is, from SERVICE_NAME or the entry file (src/api/main.ts -> "api"). */
function inferServiceName(): string {
  if (env.SERVICE_NAME) return env.SERVICE_NAME;
  const match = /(api|worker|scheduler)[/\\]main\.[jt]s$/.exec(process.argv[1] ?? '');
  return match?.[1] ?? 'rhythm';
}

function parseTrustProxy(value: string): boolean | number | string {
  if (value === 'true') return true;
  if (value === 'false' || value === '') return false;
  if (/^\d+$/.test(value)) return Number(value); // number of proxy hops to trust
  return value; // comma-separated IP addresses or CIDR ranges
}

const serviceName = inferServiceName();
const defaultMetricsPorts: Record<string, number> = { api: 9464, worker: 9465, scheduler: 9466 };

export const config = {
  ...env,
  serviceName,
  isProduction: env.NODE_ENV === 'production',
  metricsPort: env.METRICS_PORT ?? defaultMetricsPorts[serviceName] ?? 9464,
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  shutdownDelayMs: env.SHUTDOWN_DELAY_MS ?? (env.NODE_ENV === 'production' ? 5000 : 0),
  pushEnabled: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
  /** Null when the assistant is off. */
  assistant: assistantModel
    ? {
        model: assistantModel,
        fallback: fallbackModel,
        ollamaUrl: env.OLLAMA_URL ?? 'http://localhost:11434',
        /** When do questions leave your own machines, for Anthropic? */
        sentOut: isClaude(assistantModel) ? ('always' as const) : fallbackModel && isClaude(fallbackModel) ? ('when_down' as const) : ('never' as const),
      }
    : null,
  oauthRedirectHosts: env.OAUTH_REDIRECT_HOSTS.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean),
  ntfyEnabled: Boolean(env.NTFY_URL),
  ntfyPublicUrl: (env.NTFY_PUBLIC_URL ?? env.NTFY_URL)?.replace(/\/+$/, ''),
  webhookAllowPrivate:
    env.WEBHOOK_ALLOW_PRIVATE === undefined ? env.NODE_ENV !== 'production' : ['true', '1'].includes(env.WEBHOOK_ALLOW_PRIVATE),
};
