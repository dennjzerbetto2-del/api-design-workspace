// Fixed-window, per-process limits. Never trust a client-provided X-Forwarded-For:
// Express keeps trust proxy disabled and the key is its direct peer IP
// (including IPv6 subnet normalization by express-rate-limit).
export function rateOptions(env, prefix, kind, fallback, extra = {}) {
  const integer = (name, value, min, max) => {
    const raw = env[name];
    if (raw === undefined) return value;
    if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw)) ||
        Number(raw) < min || Number(raw) > max) throw Error(name + ' non valido');
    return Number(raw);
  };
  return {
    windowMs: integer('RATE_LIMIT_WINDOW_MS', 60_000, 100, 3_600_000),
    limit: integer(prefix + '_' + kind + '_LIMIT', fallback, 1, 100_000),
    legacyHeaders: false,
    standardHeaders: 'draft-8',
    identifier: prefix.toLowerCase() + '-' + kind.toLowerCase(),
    // Proxies may send X-Forwarded-For, but we deliberately ignore it.
    validate: { xForwardedForHeader: false },
    message: 'Troppe richieste. Riprova dopo il periodo indicato.',
    ...extra
  };
}
