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
  const mode = KEY_MODE_RE.exec(key)?.[1];
  if (!mode) {
    throw new Error('STRIPE_SECRET_KEY has an unrecognized prefix — expected sk_live_, sk_test_, rk_live_ or rk_test_');
  }
  return {
    secretKey: key,
    allowWrites: env.STRIPE_ALLOW_WRITES === 'true',
    isLiveMode: mode === 'live',
  };
}
