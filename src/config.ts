export type Config = {
  secretKey: string;
  allowWrites: boolean;
  isLiveMode: boolean;
};

// Secret (sk_) and restricted (rk_) keys both carry the live/test mode in an anchored prefix.
// Anything else is unrecognized — fail loud rather than default to the safe-looking "test".
const KEY_MODE_RE = /^(?:sk|rk)_(live|test)_/;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  const allowWrites = env.STRIPE_ALLOW_WRITES === 'true';
  // The write gate also swaps credentials: with writes on, a separately-scoped STRIPE_WRITE_KEY (if set)
  // replaces the default key, so the everyday key can stay read-scoped at Stripe itself.
  const writeKey = allowWrites ? env.STRIPE_WRITE_KEY?.trim() : undefined;
  const mode = KEY_MODE_RE.exec(key)?.[1];
  if (!mode) {
    throw new Error('STRIPE_SECRET_KEY has an unrecognized prefix — expected sk_live_, sk_test_, rk_live_ or rk_test_');
  }
  if (writeKey && KEY_MODE_RE.exec(writeKey)?.[1] !== mode) {
    throw new Error(`STRIPE_WRITE_KEY must be a ${mode}-mode key, matching STRIPE_SECRET_KEY`);
  }
  return {
    secretKey: writeKey || key,
    allowWrites,
    isLiveMode: mode === 'live',
  };
}
