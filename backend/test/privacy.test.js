const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();
process.env.NODE_ENV = 'production';
process.env.LOGIN_RATE_LIMIT_MAX = '40';

const routes = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');
const User = require('../models/User');
const Class = require('../models/Class');
const Student = require('../models/Student');
const Settings = require('../models/Settings');
const { Teacher } = require('../models/TeacherVolunteer');
const AuditEvent = require('../models/AuditEvent');
const password = 'Sample9' + randomUUID();
const people = {};
const headers = { 'X-VBS-Session': 'browser' };
let server, assigned, second, registered;

async function request(path, { method = 'GET', body, token, extra = {}, status = 200 } = {}) {
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
    method, body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json', ...extra,
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
  });
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const result = await response.json();
  assert.equal(response.status, status, path + ' ' + result.message);
  return { data: result.data, cookie: response.headers.get('set-cookie') };
}

const login = (userID, extra = headers) => request('/auth/login', {
  method: 'POST', body: { userID, password }, extra,
});
const refresh = (cookie, status = 200, extra = headers) => request('/auth/refresh', {
  method: 'POST', extra: { ...extra, Cookie: cookie.split(';')[0] }, body: {}, status,
});

before(async () => {
  const port = Number(process.env.TEST_MONGO_PORT || 27017);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/vbs_privacy_${randomUUID()}`, { serverSelectionTimeoutMS: 3000 });
  const app = express();
  app.use('/api', express.json(), routes);
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1');
  await AuditEvent.init();
  for (const role of ['admin', 'editor', 'viewer', 'teacher']) {
    people[role] = await User.create({ role, userID: role, password, name: role });
  }
  await Settings.create({
    year: 2026, isActive: true, vbsTitle: 'Event',
    dates: { startDate: '2026-01-01', endDate: '2026-12-31' },
    timeWindow: { stopReason: 'Internal staff message' },
  });
  [assigned, second] = await Class.create(['A', 'B'].map(name => ({ year: 2026, name, category: 'Primary' })));
  for (const cls of [assigned, second]) {
    await Teacher.create({ name: cls.name, contactNumber: '0000000000', classAssigned: cls.id,
      user: cls === assigned ? people.teacher.id : undefined });
    const student = await Student.create({
      studentId: cls.name, name: 'Student ' + cls.name, contactNumber: '0000000000',
      parentName: 'Guardian', grade: '3', gender: 'female', classAssigned: cls.id, vbsYear: 2026,
    });
    if (cls === assigned) registered = student;
  }
});

after(async () => {
  if (server) server.close();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('browser session rotates once and logout revokes the session', async () => {
  const { data, cookie } = await login('admin');
  assert(!data.refreshToken);
  for (const flag of ['HttpOnly', 'Secure', 'Partitioned', 'SameSite=None', 'Path=/api/auth']) {
    assert(cookie.includes(flag), flag);
  }
  const admin = await User.findById(people.admin.id);
  assert.match(admin.refreshTokens[0].token, /^[0-9a-f]{64}$/);
  assert.equal((await request('/auth/me', { token: data.accessToken })).data.refreshTokens, undefined);
  await refresh(cookie, 401, {});
  const next = await refresh(cookie);
  assert.notEqual(next.cookie, cookie);
  await refresh(cookie, 401);
  await request('/auth/logout', { method: 'POST', body: {}, token: next.data.accessToken, extra: headers });
  await request('/auth/me', { token: data.accessToken, status: 401 });
  await refresh(next.cookie, 401);
});

test('API clients retain body-token support and existing sessions migrate on refresh', async () => {
  const { data } = await login('editor', {});
  assert(data.refreshToken);
  const rotated = await request('/auth/refresh', { method: 'POST', body: { refreshToken: data.refreshToken } });
  assert(rotated.data.refreshToken && !rotated.cookie);
  const legacy = jwt.sign({ id: people.editor.id }, process.env.JWT_REFRESH_SECRET, { expiresIn: '1h' });
  await User.updateOne({ _id: people.editor.id }, { $push: { refreshTokens: { token: legacy } } });
  const migrated = await request('/auth/refresh', { method: 'POST', extra: headers, body: { refreshToken: legacy } });
  assert(migrated.cookie && !migrated.data.refreshToken);
  assert.equal(await User.countDocuments({ 'refreshTokens.token': legacy }), 0);
});

test('public settings contain event content without operational details', async () => {
  const { data } = await request('/settings/active');
  assert.equal(data.year, 2026);
  assert.equal(data.timeWindow, undefined);
  await request('/settings', { status: 401 });
});

test('teacher receives assigned profiles and exports, viewer reports omit private fields', async () => {
  const teacher = (await login('teacher')).data.accessToken;
  for (const path of ['/classes', '/teachers', '/students']) {
    assert.equal((await request(path, { token: teacher })).data.length, 1);
  }
  await request('/classes/' + second.id, { token: teacher, status: 403 });
  await request('/volunteers', { token: teacher, status: 403 });
  const pdf = await request('/teacher/export-data', { token: teacher });
  assert.equal(pdf.data.students[0].studentId, registered.studentId);
  const viewer = (await login('viewer')).data.accessToken;
  for (const path of ['/students', '/classes/' + assigned.id, '/reports/full-year?vbsYear=2026']) {
    const { data } = await request(path, { token: viewer });
    assert(!JSON.stringify(data).includes('0000000000'));
    assert(!JSON.stringify(data).includes('Guardian'));
  }
  await request('/teacher/export-data', { token: viewer, status: 403 });
  await request('/audit-events', { token: viewer, status: 403 });
});

test('profile changes revoke prior sessions and temporary passwords restrict access', async () => {
  const token = (await login('admin')).data.accessToken;
  const { cookie, data } = await login('viewer');
  const path = '/users/' + people.viewer.id;
  await request(path, { method: 'PUT', body: { role: 'editor' }, token });
  await refresh(cookie, 401);
  await request('/auth/me', { token: data.accessToken, status: 401 });
  await request(path + '/reset-password', { method: 'PUT', body: { newPassword: password }, token });
  const temporary = (await login('viewer')).data.accessToken;
  await request('/auth/me', { token: temporary });
  await request('/students', { token: temporary, status: 403 });
  await request('/auth/change-password', { method: 'PUT', token: temporary,
    body: { currentPassword: password, newPassword: 'Updated7' + randomUUID() } });
  await request('/auth/me', { token: temporary, status: 401 });
});

test('validation and audit records exclude credentials and raw request data', async () => {
  const token = (await login('admin')).data.accessToken;
  await request('/students?limit=0', { token, status: 400 });
  await request('/students?date=invalid', { token, status: 400 });
  await request('/auth/login', { method: 'POST', body: { userID: 42, password }, status: 400 });
  const user = await request('/users', { method: 'POST', body: { name: 'Synthetic', userID: 'newuser', role: 'editor', password },
    token, status: 201 });
  assert(!JSON.stringify(user).includes(password));
  const events = (await request('/audit-events', { token })).data;
  assert(events.some(e => e.route === '/teacher/export-data' && e.status === 200));
  assert(events.some(e => e.route === '/users/:id/reset-password' && e.actor === people.admin.id));
  assert(!JSON.stringify(events).includes(password));
  assert(!JSON.stringify(events).includes(token));
});

test('QR creation and validation use the protected body-based API', async () => {
  const token = (await login('admin')).data.accessToken;
  const session = await request('/qr-attendance/sessions', { method: 'POST', token,
    body: { date: '2026-05-01', expiryMinutes: 30, label: 'Test' }, status: 201 });
  const result = await request('/qr-attendance/validate', { method: 'POST', token, body: { token: session.data.qrPayload } });
  assert.equal(result.data.sessionId, session.data._id);
});

test('editor can submit and see own drafts while directory contacts stay private', async () => {
  const token = (await login('editor')).data.accessToken;
  const directory = await request('/students', { token });
  assert.equal(directory.data[0].contactNumber, undefined);
  const draft = await request('/students', { method: 'POST', token, status: 201,
    body: { name: 'Draft', gender: 'female', grade: '3', parentName: 'Guardian',
      contactNumber: '0000000000', village: 'Example', sameAsContact: true, religion: 'Other' } });
  const queue = await request('/students/staging', { token });
  assert.equal(queue.data[0]._id, draft.data._id);
  assert.equal(queue.data[0].contactNumber, '0000000000');
  await request('/students/staging/' + draft.data._id + '/approve', { method: 'POST', body: {}, token, status: 403 });
});

test('concurrent refresh has one winner and deactivation ends the session', async () => {
  const { cookie, data } = await login('teacher');
  const results = await Promise.all([1, 2].map(() => fetch(
    'http://127.0.0.1:' + server.address().port + '/api/auth/refresh', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Cookie: cookie.split(';')[0] },
      body: '{}',
    }
  )));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  const current = results.find(r => r.ok).headers.get('set-cookie');
  const token = (await login('admin')).data.accessToken;
  await request('/users/' + people.teacher.id, { method: 'PUT', token, body: { isActive: false } });
  await request('/auth/me', { token: data.accessToken, status: 401 });
  await refresh(current, 401);
});
