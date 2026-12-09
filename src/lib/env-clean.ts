// Side effect, imported first: @ai-sdk/anthropic builds a default provider on import and throws on an empty
// ANTHROPIC_BASE_URL, so load .env here and drop every set-but-empty *_BASE_URL before any provider package runs.
// ponytail: tsx scripts/worker don't get Next's .env loading; Node's built-in loader never overrides set vars.
try { process.loadEnvFile(".env"); } catch {}
for (const k of Object.keys(process.env)) if (k.endsWith("_BASE_URL") && !process.env[k]?.trim()) delete process.env[k];
