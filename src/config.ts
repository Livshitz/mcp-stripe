export type Config = {
  secretKey: string;
  allowWrites: boolean;
  isLiveMode: boolean;
};

export function loadConfig(env: Record<string, string | undefined>): Config {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  return {
    secretKey: key,
    allowWrites: env.STRIPE_ALLOW_WRITES === 'true',
    isLiveMode: key.startsWith('sk_live_'),
  };
}
