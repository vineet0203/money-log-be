const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const authRoutes = require('./routes/authRoutes');
const accountsRoutes = require('./routes/accountRoutes');
const subscriptionsRoutes = require('./routes/subscriptionRoutes');
const billerRoutes = require('./routes/billerRoutes');
const categoriesRoutes = require('./routes/categoryRoutes');
const transactionsRoutes = require('./routes/transactionRoutes');
const reportsRoutes = require('./routes/reportRoutes');
const usersRoutes = require('./routes/userRoutes');
const notificationsRoutes = require('./routes/notificationRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');

const plaidRoutes = require('./routes/plaidRoutes');
const webhookRoutes = require('./routes/webhookRoutes');
const billingRoutes = require('./routes/billingRoutes');
const billingController = require('./controllers/billingController');
const devRoutes = require('./routes/devRoutes');
const inquiryRoutes = require('./routes/inquiryRoutes');
const receiptRoutes = require('./routes/receiptRoutes');
const morgan = require('morgan');

const app = express();

// Trust the first proxy to allow express-rate-limit to read X-Forwarded-For
app.set('trust proxy', 1);

const rawOrigins = [
  process.env.CORS_ORIGINS,
  process.env.FRONTEND_URL,
]
  .filter(Boolean)
  .join(',');

const allowedOrigins = Array.from(
  new Set(
    (rawOrigins || 'http://localhost:3000')
      .split(',')
      .map((origin) => origin.trim().replace(/\/$/, ''))
      .filter(Boolean)
  )
);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow mobile apps, curl, or requests with no origin header
    if (!origin) return callback(null, true);
    const normalizedOrigin = origin.replace(/\/$/, '');
    if (allowedOrigins.includes('*') || allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }
    console.warn(`[CORS] Blocked origin: ${origin} | Allowed: ${allowedOrigins.join(', ')}`);
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));
app.options('/{*splat}', cors(corsOptions));

// Stripe webhook must receive raw body before express.json()
app.post('/api/webhook/stripe', express.raw({ type: 'application/json' }), billingController.handleStripeWebhook);

app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      if (req.originalUrl && req.originalUrl.startsWith('/api/webhook')) {
        req.rawBody = buf;
      }
    },
  })
);
app.use(cookieParser());
app.use(morgan('dev'));

app.use('/api/auth', authRoutes);
app.use('/api/accounts', accountsRoutes);
app.use('/api/subscriptions', subscriptionsRoutes);
app.use('/api/billers', billerRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/transactions', transactionsRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.use('/api/plaid', plaidRoutes);
app.use('/api/webhook', webhookRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/dev', devRoutes);
app.use('/api/inquiries', inquiryRoutes);
app.use('/api/receipts', receiptRoutes);

// Public receipt share links (must be outside /api/pos, which requires auth)
const publicReceiptRoutes = require('./routes/publicReceiptRoutes');
app.use('/api/public/receipts', publicReceiptRoutes);

// POS Autonomous Subsystem
const posRoutes = require('./routes/pos');
app.use('/api/pos', posRoutes);

// Serve uploads statically with MIME-sniffing protection
app.use('/uploads', express.static(path.join(__dirname, '../uploads'), {
  index: false,
  dotfiles: 'deny',
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "script-src 'none'; base-uri 'none'");
  },
}));

const errorHandler = require('./middleware/errorHandler');

app.get('/', (req, res) => {
  res.json({ message: 'Welcome to money-log API' });
});

// 404 Handler for undefined API routes
app.use((req, res, next) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Global Express Error Handler (§5.3)
app.use(errorHandler);

module.exports = app;
