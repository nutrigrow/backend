require('dotenv').config();
const app = require('./app');
const prisma = require('./config/database');

const PORT = process.env.PORT || 5000;

let server = null;
let isShuttingDown = false;

// Graceful shutdown handler
const gracefulShutdown = async (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n${signal} received. Shutting down gracefully...`);

    const forceTimer = setTimeout(async () => {
        console.error('Forced shutdown after timeout');
        await prisma.$disconnect().catch(() => {});
        process.exit(1);
    }, 10000);
    forceTimer.unref();

    try {
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }
        await prisma.$disconnect();
        clearTimeout(forceTimer);
        process.exit(0);
    } catch (err) {
        console.error('Error during shutdown:', err);
        process.exit(1);
    }
};

const startServer = async () => {
    try {
        // Test database connection
        await prisma.$connect();
        console.log('✅ Database connected successfully');

        server = app.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
            console.log(`📌 Environment: ${process.env.NODE_ENV || 'development'}`);
        });
        // Keep-alive timeouts higher than reverse proxy defaults (Railway/Nginx)
        server.keepAliveTimeout = 65000;
        server.headersTimeout = 66000;
    } catch (error) {
        console.error('❌ Failed to start server:', error);
        await prisma.$disconnect();
        process.exit(1);
    }
};

// Handle shutdown signals
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle unhandled rejections
process.on('unhandledRejection', (err) => {
    console.error('💥 Unhandled Rejection:', err);
    gracefulShutdown('UNHANDLED_REJECTION');
});

startServer();
