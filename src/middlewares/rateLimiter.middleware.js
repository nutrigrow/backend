const rateLimit = require('express-rate-limit');

const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

/**
 * Global rate limiter — applies to all routes.
 * 100 requests per 15 minutes per IP (relaxed in dev).
 */
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: isDev ? 1000 : 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        status: 'fail',
        message: 'Terlalu banyak request dari IP ini, coba lagi setelah 15 menit',
    },
});

/**
 * Auth rate limiter — stricter, applies to login/register/forgot-password.
 * 5 failed requests per 15 minutes per IP (50 in dev).
 * skipSuccessfulRequests: true memastikan login yang sukses (password benar) tidak dihitung.
 */
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isDev ? 50 : 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        status: 'fail',
        message: 'Terlalu banyak percobaan, coba lagi setelah 15 menit',
    },
});

module.exports = { globalLimiter, authLimiter };
