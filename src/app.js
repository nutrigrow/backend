const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const helmet = require('helmet');
const hpp = require('hpp');
const rateLimit = require('express-rate-limit');
const path = require('path');
const passport = require('./config/passport');
const routes = require('./routes');
const errorHandler = require('./middlewares/errorHandler.middleware');

const app = express();

// Trust Railway's first reverse proxy hop so req.ip & rate limiting use real client IP
app.set('trust proxy', 1);

// ============================================
// SECURITY MIDDLEWARE
// ============================================

// Set security HTTP headers
app.use(
    helmet({
        crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
);

// Safe inline global rate limiter (does not modify local rateLimiter.middleware.js;
// allows >=300 req / 15 min per IP in production for shared Wi-Fi networks)
const safeGlobalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === 'production' ? 300 : 1000,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    message: {
        status: 'fail',
        message: 'Terlalu banyak request dari IP ini, coba lagi setelah 15 menit',
    },
});
app.use(safeGlobalLimiter);

// Prevent HTTP Parameter Pollution
app.use(hpp());

// CORS configuration — explicit allowlist with production NutriGrow domains
const normalizeOrigin = (value) => String(value || '').trim().replace(/\/+$/, '');
const defaultProdOrigins = ['https://www.nutrigrow.me', 'https://nutrigrow.me'];
const envCorsOrigins = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
const frontendOrigin = normalizeOrigin(process.env.FRONTEND_URL);
const devOrigins =
    process.env.NODE_ENV !== 'production'
        ? [
              'http://localhost:5173',
              'http://localhost:3000',
              'http://127.0.0.1:5173',
              'http://127.0.0.1:3000',
          ]
        : [];
const allowedOrigins = new Set([
    ...defaultProdOrigins,
    ...(frontendOrigin ? [frontendOrigin] : []),
    ...envCorsOrigins,
    ...devOrigins,
]);

app.use(
    cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.has(normalizeOrigin(origin))) {
                return callback(null, true);
            }
            return callback(null, false);
        },
        credentials: true,
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
        allowedHeaders: ['Content-Type', 'Authorization'],
    })
);

// ============================================
// BODY PARSING & LOGGING
// ============================================

app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Menyajikan folder static upload
app.use('/public', express.static(path.join(__dirname, '../public')));

// ============================================
// PASSPORT (Google OAuth)
// ============================================

app.use(passport.initialize());

// ============================================
// ROUTES
// ============================================

app.use('/api', routes);

// Health check
app.get('/', (req, res) => {
    res.json({
        status: 'success',
        message: 'NutriGrow Backend API is running 🚀',
        version: '1.0.0',
    });
});

// ============================================
// ERROR HANDLING
// ============================================

// 404 handler
app.use((req, res) => {
    res.status(404).json({
        status: 'fail',
        message: `Route ${req.originalUrl} tidak ditemukan`,
    });
});

// Global error handler (must be last)
app.use(errorHandler);

module.exports = app;
