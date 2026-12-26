const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const express = require('express');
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
const password = 'Sample9' + randomUUID();
const people = {};
const headers = { 'X-VBS-Session': 'browser' };
let server, token, event;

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
const { Volunteer } = require('../models/TeacherVolunteer');
const { TeacherAttendance, VolunteerAttendance } = require('../models/Attendance');
const { StagingStudent, StagingTeacher, StagingVolunteer } = require('../models/Staging');
const QRSession = require('../models/QRSession');
const date = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const year = Number(date.slice(0, 4));
const dates = { startDate: new Date(Date.now() - 3 * 86400000), endDate: new Date(Date.now() + 3 * 86400000) };
const missing = () => new mongoose.Types.ObjectId().toString();
const api = async (method, path, body = {}, status = 200) =>
  (await request(path, { method, body, token, status })).data;

before(async () => {
  const port = Number(process.env.TEST_MONGO_PORT || 27017);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/vbs_workflows_${randomUUID()}`, { serverSelectionTimeoutMS: 3000 });
  const app = express();
  app.use('/api', express.json(), routes);
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1');
  for (const role of ['admin', 'editor', 'teacher']) {
    people[role] = await User.create({ role, userID: role, password, name: role });
  }
  token = (await login('admin')).data.accessToken;
  event = await Settings.create({ year, dates, vbsTitle: 'Event', isActive: true });
});

after(async () => {
  if (server) server.close();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('failed activation preserves the event and concurrent switches leave one active year', async () => {
  const current = '/settings/' + event.id;
  await api('PUT', '/settings/' + missing() + '/activate', {}, 404);
  await api('PUT', current, { isActive: false }, 409);
  await api('PUT', current, { year: year + 1 }, 409);
  await api('POST', '/settings', { year, dates, vbsTitle: 'Duplicate', isActive: true }, 409);
  assert.equal((await Settings.findOne({ isActive: true })).id, event.id);
  const other = await api('POST', '/settings', { year: year + 1, dates, vbsTitle: 'Other', isActive: true }, 201);
  assert.equal((await Settings.findById(event.id)).isActive, false);
  await Promise.all([api('PUT', current + '/activate'), api('PUT', '/settings/' + other._id + '/activate')]);
  assert.equal(await Settings.countDocuments({ isActive: true }), 1);
  await api('PUT', current, { isActive: true, tagline: 'Updated' });
  assert.equal((await Settings.findOne({ isActive: true })).id, event.id);
});

test('staged student keeps the original year and bulk uses single approval duplicate rules', async () => {
  const data = { name: 'A. (B)', gender: 'female', grade: '3', vbsYear: year, createdBy: people.editor.id, contactNumber: '1234567890' };
  const [first, duplicate, old] = await StagingStudent.create([data, data, { ...data, vbsYear: year - 1 }]);
  const path = '/students/staging';
  assert.equal((await request(path + '?vbsYear=' + year, { token })).data.length, 2);
  await api('POST', path + '/' + old.id + '/approve', {}, 409);
  const student = await api('POST', path + '/' + first.id + '/approve', { grade: '6' }, 201);
  assert.equal(student.category, 'Junior');
  assert.equal(student.vbsYear, year);
  const result = await api('POST', path + '/bulk-approve', { ids: [first.id, duplicate.id, old.id] });
  assert.equal(result.failed.length, 3);
  assert.equal(await Student.countDocuments(), 1);
  assert.equal(await StagingStudent.countDocuments(), 2);
  await api('POST', path + '/' + duplicate.id + '/reject', { reason: 'Duplicate' });
  assert.ok(await StagingStudent.exists({ _id: old.id }));
});

for (const [key, Model, Staging, Attendance] of [
  ['teacher', Teacher, StagingTeacher, TeacherAttendance],
  ['volunteer', Volunteer, StagingVolunteer, VolunteerAttendance],
]) {
  test(key + ' concurrent approvals consume once and keep duplicate pending', async () => {
    const data = { name: 'New staff', contactNumber: '1234567890', role: 'Food', createdBy: people.editor.id };
    const [a, b] = await Staging.create([data, data]);
    const path = '/' + key + 's/staging/bulk-approve';
    const results = await Promise.all([a, a, b].map(doc => api('POST', path, { ids: [doc.id, doc.id] })));
    assert.equal(results.flatMap(r => r.approved).length, 1);
    assert.equal(results.flatMap(r => r.failed).length, 2);
    assert.equal(await Model.countDocuments({ name: data.name }), 1);
    assert.equal(await Staging.countDocuments(), 1);
  });

  test(key + ' batch reports missing, inactive and repeated entries, then saves corrected rows', async () => {
    const person = await Model.create({ name: 'Active', contactNumber: '1234567890', role: 'Food' });
    const other = await Model.create({ name: 'Inactive', contactNumber: '1234567891', role: 'Food', isActive: false });
    const submit = ids => api('POST', '/attendance/' + key + 's', {
      date, records: ids.map(id => ({ [key + 'Id']: id, status: 'present' })),
    }, 201);
    const result = await submit([person.id, missing(), person.id, other.id]);
    assert.equal(result.created.length, 1);
    assert.equal(result.failed.length, 3);
    await Model.updateOne({ _id: other.id }, { isActive: true });
    assert.equal((await submit([other.id])).created.length, 1);
    assert.equal((await Attendance.findOne({ [key]: person.id })).modificationHistory.length, 0);
  });
}

test('assignment from either side handles replacement, invalid targets, archive and deletion', async () => {
  const [a, b] = await Class.create(['A', 'B'].map(name => ({ name, year, category: 'Primary' })));
  const create = (name, cls) => api('POST', '/teachers', { name, contactNumber: '5555555555', classAssigned: cls.id }, 201);
  const first = await create('First', a);
  const second = await create('Second', b);
  await api('PUT', '/teachers/' + missing() + '/assign-class', { classId: b.id }, 404);
  assert.equal(String((await Class.findById(b.id)).teacher), second._id);
  await api('PUT', '/teachers/' + first._id + '/assign-class', { classId: b.id });
  assert.equal((await Class.findById(a.id)).teacher, null);
  assert.equal((await Teacher.findById(second._id)).classAssigned, null);
  await api('PUT', '/classes/' + a.id, { teacher: first._id });
  assert.equal((await Class.findById(b.id)).teacher, null);
  await api('DELETE', '/classes/' + a.id);
  assert.equal((await Teacher.findById(first._id)).classAssigned, null);
  await api('PUT', '/teachers/' + first._id, { classAssigned: a.id }, 404);
  await api('PUT', '/teachers/' + first._id, { classAssigned: b.id });
  await api('DELETE', '/teachers/' + first._id);
  assert.equal((await Class.findById(b.id)).teacher, null);
});

test('QR failure rolls back, self scan is unique and admin overrides retain audit history', async () => {
  const teacher = await Teacher.create({ name: 'Scanner', contactNumber: '0000000000', user: people.teacher.id });
  const session = await api('POST', '/qr-attendance/sessions', { date, expiryMinutes: 30 }, 201);
  const mark = (status, code) => api('POST', '/qr-attendance/admin-scan', {
    teacherId: teacher.id, sessionId: session._id, status,
  }, code);
  const original = TeacherAttendance.create;
  try {
    TeacherAttendance.create = async () => { throw new Error('Simulated write failure'); };
    await mark('leave', 500);
  } finally {
    TeacherAttendance.create = original;
  }
  assert.equal((await QRSession.findById(session._id)).scans.length, 0);
  const teacherToken = (await login('teacher')).data.accessToken;
  const scan = status => request('/qr-attendance/scan', {
    method: 'POST', token: teacherToken, body: { token: session.qrPayload }, status,
  });
  await scan(200);
  await scan(400);
  await mark('absent');
  await mark('leave');
  const scans = (await QRSession.findById(session._id)).scans;
  assert.equal(scans.length, 1);
  assert.equal(scans[0].status, 'leave');
  const record = await TeacherAttendance.findOne({ teacher: teacher.id });
  assert.equal(record.status, 'leave');
  assert.equal(record.modificationHistory.at(-1).changes[0].previousStatus, 'absent');
});

test('stale forms cannot register or mark attendance under a different event', async () => {
  const stale = { vbsYear: year - 1, date };
  await api('POST', '/students', { ...stale, name: 'Wrong year', grade: '4', gender: 'male' }, 409);
  await api('POST', '/qr-attendance/sessions', stale, 409);
  for (const kind of ['teachers', 'volunteers']) {
    await api('POST', '/attendance/' + kind, { ...stale, records: [{}] }, 409);
  }
  assert.equal(await Student.countDocuments({ name: 'Wrong year' }), 0);
});

test('partial settings edits preserve the attendance stop and reject reversed dates', async () => {
  const path = '/settings/' + event.id;
  await api('PUT', path, { timeWindow: { attendanceStopped: true, stopReason: 'Holiday' } });
  const updated = await api('PUT', path, { timeWindow: { studentAttendance: { startTime: '09:00' } } });
  assert.equal(updated.timeWindow.stopReason, 'Holiday');
  assert.equal(updated.timeWindow.attendanceStopped, true);
  await api('PUT', path, { dates: { startDate: dates.endDate, endDate: dates.startDate } }, 400);
  assert.equal((await Settings.findById(event.id)).isActive, true);
});
