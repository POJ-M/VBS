const AuditEvent = require('../models/AuditEvent');

const privateFields = new Set([
  'contactNumber', 'contact', 'whatsappNumber', 'email', 'dateOfBirth', 'parentName',
  'schoolName', 'lastLogin', 'userID', 'notes', 'remarks', 'stopReason', 'stoppedBy',
]);

function privacy(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  res.set('Referrer-Policy', 'no-referrer');
  const json = res.json.bind(res);
  res.json = body => {
    // Apply the same field policy to nested, populated and aggregated report rows.
    const role = req.user?.role;
    const limited = role === 'viewer' || (role === 'editor' && !req.path.includes('/staging'));
    if (!limited || req.path.startsWith('/auth/') || req.method !== 'GET') return json(body);
    return res.type('json').send(JSON.stringify(body, (key, value) =>
      privateFields.has(key) ? undefined : value));
  };

  res.once('finish', () => {
    const route = req.route?.path;
    if (!route || req.method === 'OPTIONS' || route === '/auth/refresh') return;
    if (req.method === 'GET' && !route.startsWith('/reports/') && route !== '/teacher/export-data') return;
    const id = req.params?.id || req.params?.studentId || req.params?.classId;
    AuditEvent.create({
      actor: req.user?._id || req.auditActor,
      target: /^[a-f0-9]{24}$/i.test(id) ? id : undefined,
      route, method: req.method, status: res.statusCode,
    }).catch(() => console.error('Audit event could not be saved'));
  });
  next();
}

async function auditLog(req, res, next) {
  try {
    const events = await AuditEvent.find().sort({ occurredAt: -1 }).limit(100).lean();
    res.json({ success: true, data: events });
  } catch (err) { next(err); }
}

module.exports = { privacy, auditLog };
