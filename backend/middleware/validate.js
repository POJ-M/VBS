const pick = (source, fields) => Object.fromEntries(
  fields.split(' ').filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]])
);

function validShape(value, depth = 0) {
  if (depth > 8) return false;
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, item]) =>
    !key.startsWith('$') && !key.includes('.') && !['__proto__', 'constructor', 'prototype'].includes(key)
    && validShape(item, depth + 1));
}

function validate(req, res, next) {
  const reject = message => res.status(400).json({ success: false, message });
  if (!validShape(req.body) || Array.isArray(req.body) || (req.body && typeof req.body !== 'object')) {
    return reject('Invalid request structure');
  }
  for (const [key, value] of Object.entries(req.query)) {
    if (typeof value !== 'string' || value.length > 200) return reject('Invalid query parameter');
    if (['limit', 'page'].includes(key) && !/^[1-9]\d{0,5}$/.test(value)) return reject('Invalid pagination');
    if (['year', 'vbsYear'].includes(key) && value && !/^\d{4}$/.test(value)) return reject('Invalid year');
    if (['date', 'startDate', 'endDate'].includes(key) && value && !Number.isFinite(Date.parse(value))) {
      return reject('Invalid date');
    }
  }
  if (Number(req.query.limit) > 1000) return reject('Limit must not exceed 1000');
  const body = req.body || {};
  if (body.date !== undefined && (typeof body.date !== 'string' || !Number.isFinite(Date.parse(body.date)))) {
    return reject('Invalid date');
  }
  if (body.stop !== undefined && typeof body.stop !== 'boolean') return reject('Invalid window status');
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') return reject('Invalid account status');
  for (const key of ['token', 'refreshToken', 'userID', 'password', 'newPassword', 'currentPassword', 'name']) {
    if (body[key] != null && typeof body[key] !== 'string') return reject('Invalid field type');
  }
  const password = body.newPassword ?? (req.path === '/users' ? body.password : undefined);
  if (typeof password === 'string' && Buffer.byteLength(password) > 72) return reject('Password exceeds 72 bytes');
  for (const key of ['ids', 'studentIds']) {
    if (body[key] !== undefined && (!Array.isArray(body[key]) || !body[key].every(id =>
      typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)))) return reject('Invalid selection');
  }
  next();
}

const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
module.exports = { pick, validate, literal };
