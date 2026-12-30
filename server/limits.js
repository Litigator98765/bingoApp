const rateLimit = require('express-rate-limit');

// Per-IP rate limiter. `enabled` is false in tests. skip(req): requests that don't count.
function makeLimiter(enabled) {
  return (max, windowMinutes = 15, skip = () => false) =>
    enabled
      ? rateLimit({
          windowMs: windowMinutes * 60 * 1000,
          max,
          skip,
          standardHeaders: true,
          legacyHeaders: false,
          message: { error: 'Too many requests. Please wait a few minutes and try again.' },
        })
      : (req, res, next) => next();
}

module.exports = { makeLimiter };
