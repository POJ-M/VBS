const { createHash, randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { generateTokens } = require('../middleware/auth');

const cookie = 'vbs_refresh';
const browser = req => req.get('X-VBS-Session') === 'browser';
const digest = token => createHash('sha256').update(token).digest('hex');

function options() {
  const secure = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true, secure, path: '/api/auth',
    sameSite: secure ? 'none' : 'lax', partitioned: secure,
  };
}

// Cookie use requires a non-simple header. Only the configured web origins
// may send it through the server's credentialed CORS policy.
function readToken(req) {
  if (typeof req.body?.refreshToken === 'string' && req.body.refreshToken) {
    return req.body.refreshToken; // Existing clients and one-time browser migration.
  }
  if (!browser(req)) return null;
  return req.get('cookie')?.split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
}

function clearCookie(res) {
  res.clearCookie(cookie, options());
}

function sendSession(req, res, tokens, user) {
  const data = { accessToken: tokens.accessToken };
  if (user) {
    const { _id, userID, name, role, email, mustChangePassword } = user;
    data.user = { _id, userID, name, role, email, mustChangePassword };
  }
  if (browser(req)) {
    const { exp } = jwt.decode(tokens.refreshToken);
    res.cookie(cookie, tokens.refreshToken, { ...options(), expires: new Date(exp * 1000) });
  } else {
    data.refreshToken = tokens.refreshToken;
  }
  return res.json({ success: true, data });
}

async function startSession(user) {
  const sid = randomUUID();
  const tokens = generateTokens(user._id, sid, user.sessionVersion);
  const entry = { sid, token: digest(tokens.refreshToken), createdAt: new Date() };
  const result = await User.updateOne(
    { _id: user._id, password: user.password, isActive: true, role: user.role },
    { $push: { refreshTokens: { $each: [entry], $slice: -5 } }, $set: { lastLogin: new Date() } }
  );
  return result.matchedCount ? tokens : null;
}

async function rotateSession(token) {
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (claims.kind && claims.kind !== 'refresh') return null;
  const sid = claims.sid || randomUUID();
  const tokens = generateTokens(claims.id, sid, claims.version);
  // Compare and replace a single session atomically. Older sessions used raw JWTs.
  const result = await User.updateOne({
    _id: claims.id, isActive: true,
    'refreshTokens.token': claims.sid ? digest(token) : token,
  }, {
    $set: { 'refreshTokens.$': { sid, token: digest(tokens.refreshToken), createdAt: new Date() } },
  });
  return result.matchedCount ? tokens : null;
}

module.exports = { readToken, sendSession, clearCookie, startSession, rotateSession };
