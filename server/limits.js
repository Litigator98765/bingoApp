const rateLimit = require('express-rate-limit');

// Per-IP rate limiter. `enabled` is false in tests.
function makeLimiter(enabled) {
  return (max, windowMinutes = 15) =>
    enabled
      ? rateLimit({
          windowMs: windowMinutes * 60 * 1000,
          max,
          standardHeaders: true,
          legacyHeaders: false,
          message: { error: 'Too many requests. Please wait a few minutes and try again.' },
        })
      : (req, res, next) => next();
}

module.exports = { makeLimiter };
