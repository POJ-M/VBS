const errorHandler = (err, req, res, next) => {
  console.error(JSON.stringify({ route: req.route?.path, method: req.method, code: err.code, name: err.name }));
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status || 400).json({ success: false, message: 'Invalid request body' });
  }

  // Mongoose bad ObjectId
  if (err.name === 'CastError') {
    return res.status(404).json({ success: false, message: 'Resource not found' });
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    return res.status(409).json({ success: false, message: 'A matching record already exists' });
  }
  if (err.name === 'ValidationError') {
    return res.status(400).json({ success: false, message: 'Please check the submitted fields' });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }
  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ success: false, message: 'Token has expired' });
  }

  // CORS errors
  if (err.message?.startsWith('CORS:')) {
    return res.status(403).json({ success: false, message: 'Origin not allowed' });
  }

  // Mongoose connection errors — don't expose DB details
  if (err.name === 'MongoNetworkError' || err.name === 'MongooseServerSelectionError') {
    return res.status(503).json({ success: false, message: 'Service temporarily unavailable' });
  }

  // FIX: In production, never expose internal error messages
  const statusCode = err.statusCode || 500;
  const message =
    process.env.NODE_ENV === 'production' && statusCode === 500
      ? 'An internal server error occurred'
      : err.message || 'Server Error';

  res.status(statusCode).json({ success: false, message });
};

const notFound = (req, res, next) => {
  const silentPaths = [
    '/favicon.ico', '/robots.txt', '/sitemap.xml',
    '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png',
    '/manifest.json', '/.well-known/appspecific/com.chrome.devtools.json',
  ];
  if (silentPaths.includes(req.path)) {
    return res.status(404).end();
  }
  const error = new Error(`Route not found: ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
};

module.exports = { errorHandler, notFound };
