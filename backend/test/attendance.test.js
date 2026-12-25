// Run against a disposable local mongod. Never load .env or use MONGODB_URI.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const express = require('express');
process.env.JWT_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();
process.env.NODE_ENV = 'test';
const { generateTokens } = require('../middleware/auth');
const routes = require('../routes');
const { errorHandler } = require('../middleware/errorHandler');
const Student = require('../models/Student');
const User = require('../models/User');
const Class = require('../models/Class');
const Settings = require('../models/Settings');
const { StudentAttendance: Roll } = require('../models/Attendance');
const { dayOf } = require('../services/enrollmentService');

const today = dayOf(new Date());
const day = offset => new Date(+today + offset * 86400000);
const year = today.getUTCFullYear();
let server, token, admin, first, second, old, person;

before(async () => {
  const port = Number(process.env.TEST_MONGO_PORT || 27017);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  await mongoose.connect(`mongodb://127.0.0.1:${port}/vbs_test_${randomUUID()}`, { serverSelectionTimeoutMS: 3000 });
  await Roll.init();
  const app = express();
  app.use(express.json(), routes, errorHandler);
  server = app.listen(0, '127.0.0.1');
  admin = await User.create({ userID: 'admin', name: 'Admin', role: 'admin', password: randomUUID() });
  token = generateTokens(admin.id).accessToken;
  const dates = { startDate: day(-10), endDate: day(1) };
  await Settings.create({ year, isActive: true, dates, vbsTitle: 'Event' });
  await Settings.create({ year: year - 1, dates, vbsTitle: 'Previous' });
  [first, second, old] = await Class.create(['Three', 'Four', 'Previous'].map((name, i) => ({
    name, category: 'Primary', year: i === 2 ? year - 1 : year,
  })));
  person = await Student.create({
    studentId: 'S1', name: 'Synthetic', grade: '3', gender: 'female', vbsYear: year,
    classAssigned: first.id, religion: 'Hindu', createdAt: day(-9), contactNumber: '0000000000',
  });
  for (let n = -5; n <= -2; n++) {
    await Roll.create({ class: first.id, date: day(n), submittedBy: admin.id, vbsYear: year,
      records: [{ student: person.id, status: 'present' }] });
  }
});

after(async () => {
  if (server) server.close();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function api(method, path, data, status = 200) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  assert.equal(response.status, status, path + ': ' + result.message);
  return result.data;
}
const get = path => api('GET', path);
const mark = (id, status = 'present') => ({ studentId: id, status });
const submit = (cls, records, status, date = today) =>
  api('POST', '/attendance/students', { classId: cls.id, records, date }, status);

test('transfer keeps original records and rejects cross-year assignment', async () => {
  const allocate = cls => ({ studentIds: [person.id], classId: cls.id });
  await api('PUT', '/students/bulk-allocate', allocate(old), 400);
  await api('PUT', '/students/bulk-allocate', allocate(second));
  await api('PUT', '/students/bulk-allocate', allocate(second));
  const saved = await Student.findById(person.id).select('+classHistory');
  assert.equal(saved.classHistory.length, 1);
  assert.equal(String(saved.classHistory[0].fromClass), first.id);
  assert.equal(String(saved.classHistory[0].toClass), second.id);
  assert.deepEqual(saved.classHistory[0].effectiveDate, today);
  assert.equal((await get('/classes/' + first.id + '?date=' + day(-1).toISOString())).studentCount, 1);
  assert.equal((await get('/classes/' + second.id + '?date=' + day(-1).toISOString())).studentCount, 0);
  assert.equal(await Roll.countDocuments({ class: first.id }), 4);
});

test('invalid, duplicated, incomplete, out-of-year and out-of-schedule marks are refused', async () => {
  await submit(first, [mark(person.id)], 409);
  await submit(old, [mark(person.id)], 400);
  await submit(second, [mark(person.id), mark(person.id)], 400);
  await submit(second, [mark(person.id, 'unmarked')], 400);
  await submit(second, [mark(person.id)], 400, day(1));
  await submit(second, [mark(person.id)], 400, day(-11));
  const peer = await Student.create({ name: 'Peer', grade: '3', gender: 'male',
    vbsYear: year, classAssigned: second.id, studentId: 'S2' });
  await submit(second, [mark(person.id)], 409);
  await api('DELETE', '/students/bulk', { ids: [peer.id] });
  await submit(second, [mark(person.id), mark(peer.id)], 409);
  assert.equal(await Roll.countDocuments({ class: second.id }), 0);
});

test('six-day legacy history is preserved across student, class, annual and export reports', async () => {
  // A historical roll predating the new enrollment log is the source of truth.
  await Roll.create({ class: second.id, date: day(-1), submittedBy: admin.id, vbsYear: year,
    records: [{ student: person.id, status: 'present' }] });
  await submit(second, [mark(person.id, 'absent')], 201);
  const { attendance } = await get('/reports/student/' + person.id);
  assert.deepEqual([attendance.present, attendance.total, attendance.rate], [5, 6, 83]);
  assert.deepEqual(attendance.history.map(h => h.class.name), ['Three', 'Three', 'Three', 'Three', 'Four', 'Four']);
  const former = await get('/reports/class/' + first.id);
  assert.equal(former.students[0].present, 4);
  const annual = await get('/reports/full-year?vbsYear=' + year);
  const stats = annual.classes.map(c => c.students[0]);
  assert.deepEqual(stats.map(s => [s.totalDays, s.percentage]).sort(), [[2, 50], [4, 100]]);
  const pdf = await get('/teacher/export-data?classId=' + first.id);
  assert.equal(pdf.students.length, 0);
  assert.equal(pdf.attendanceStudents[0].totalDays, 4);
  assert.equal(pdf.attendanceStudents[0].contactNumber, undefined);
});

test('same-day moves cannot duplicate a mark, even under competing writes', async () => {
  await api('PUT', '/students/' + person.id, { classAssigned: first.id });
  await submit(first, [mark(person.id)], 409);
  await assert.rejects(Roll.create({ class: first.id, date: today, vbsYear: year, submittedBy: admin.id,
    rosterChecked: true, records: [{ student: person.id, status: 'present' }] }), { code: 11000 });
  await api('PUT', '/students/' + person.id, { classAssigned: null });
  assert.equal((await Student.findById(person.id)).religion, 'Hindu');
});

test('archive preserves reports and corrections, restore requires explicit allocation', async () => {
  await api('DELETE', '/students/' + person.id);
  await api('DELETE', '/classes/' + first.id);
  assert.equal((await get('/classes?archived=true'))[0]._id, first.id);
  assert.equal((await get('/students')).length, 0);
  assert.equal((await get('/students?archived=true')).length, 2);
  assert.equal((await get('/reports/class/' + first.id)).students[0].present, 4);
  assert.equal((await get('/reports/student/' + person.id)).attendance.total, 6);
  const roll = await Roll.findOne({ date: today });
  const path = '/attendance/students/' + roll.id + '/modify';
  const changes = [{ studentId: person.id, newStatus: 'present' }];
  await api('PUT', path, { changes }, 400);
  await api('PUT', path, { changes, reason: 'Confirmed by teacher' });
  assert.equal((await get('/reports/student/' + person.id)).attendance.rate, 100);
  await api('PUT', '/classes/' + first.id + '/restore');
  await api('PUT', '/students/' + person.id + '/restore');
  assert.equal((await get('/students'))[0].classAssigned, null);
  assert.equal((await get('/classes?archived=true')).length, 0);
});

test('dashboard and annual report respect the selected year', async () => {
  const prev = await get('/analytics/dashboard?vbsYear=' + (year - 1));
  assert.equal(prev.students.total, 0);
  assert.equal(prev.classes.total, 1);
  assert.equal((await get('/reports/full-year?vbsYear=' + (year - 1))).summary.totalStudents, 0);
});

test('new registration, late addition, and teacher roster keep historical contact fields private', async () => {
  const { Teacher } = require('../models/TeacherVolunteer');
  const teacher = await User.create({ userID: 'teacher', name: 'Teacher', role: 'teacher', password: randomUUID() });
  await Teacher.create({ name: 'Teacher', contactNumber: '0000000000', user: teacher.id, classAssigned: second.id });
  const student = await api('POST', '/students', {
    name: 'New', gender: 'male', grade: '3', classAssigned: second.id,
  }, 201);
  const roll = await Roll.findOne({ date: today });
  const correction = studentId => ({ reason: 'Late arrival', changes: [{ studentId, newStatus: 'present' }] });
  await api('PUT', '/attendance/students/' + roll.id + '/modify', correction(student._id));
  const earlier = await Roll.findOne({ date: day(-1) });
  await api('PUT', '/attendance/students/' + earlier.id + '/modify', correction(student._id), 409);
  const adminToken = token;
  try {
    token = generateTokens(teacher.id).accessToken;
    const saved = await get('/classes/' + second.id + '?date=' + today.toISOString());
    assert.equal(saved.students.length, 2);
    assert(saved.students.every(s => !('contactNumber' in s) && !('classHistory' in s)));
    await api('GET', '/classes/' + first.id, undefined, 403);
    await api('PUT', '/students/' + person.id + '/restore', undefined, 403);
  } finally {
    token = adminToken;
  }
});

test('two concurrent validated writes for one student and day cannot both commit', async () => {
  const competing = [first, second].map(cls => Roll.create({
    class: cls.id, date: day(-8), vbsYear: year, rosterChecked: true, submittedBy: admin.id,
    records: [{ student: person.id, status: 'present' }],
  }));
  const results = await Promise.allSettled(competing);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 11000);
});

test('selected year controls teacher and volunteer attendance', async () => {
  const { Teacher, Volunteer } = require('../models/TeacherVolunteer');
  const { TeacherAttendance, VolunteerAttendance } = require('../models/Attendance');
  const teacher = await Teacher.findOne();
  const volunteer = await Volunteer.create({ name: 'Helper', role: 'Events', contactNumber: '0000000000' });
  const record = { date: day(-365), vbsYear: year - 1, status: 'present', markedBy: admin.id };
  await TeacherAttendance.create({ ...record, teacher: teacher.id });
  await VolunteerAttendance.create({ ...record, volunteer: volunteer.id });
  const previous = '?vbsYear=' + (year - 1);
  assert.equal((await get('/reports/teacher/' + teacher.id + previous)).ownAttendance.present, 1);
  assert.equal((await get('/reports/volunteer/' + volunteer.id + previous)).attendance.present, 1);
  assert.equal((await get('/reports/teacher/' + teacher.id)).ownAttendance.present, 0);
  assert.equal((await get('/reports/volunteer/' + volunteer.id)).attendance.present, 0);
});
