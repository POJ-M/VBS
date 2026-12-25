const Student = require('../models/Student');
const Class = require('../models/Class');
const { StudentAttendance } = require('../models/Attendance');
const { normalizeToISTMidnight } = require('./attendanceWindowService');

function invalid(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function dayOf(value) {
  if (!value || !Number.isFinite(new Date(value).getTime())) invalid('Invalid attendance date');
  return normalizeToISTMidnight(value);
}

async function destination(classId, year) {
  const cls = await Class.findOne({ _id: classId, year, isActive: { $ne: false } });
  if (!cls) invalid('Choose an active class in the same VBS year');
  return cls;
}

function changeFor(student, toClass, user, reason) {
  const fromClass = student.classAssigned || null;
  if (String(fromClass) === String(toClass)) return null;
  return {
    fromClass, toClass, reassignedBy: user._id,
    effectiveDate: dayOf(new Date()), reassignedAt: new Date(),
    reason: String(reason || 'Class allocation').trim().slice(0, 300),
  };
}

function classAt(student, day) {
  if (student.createdAt && dayOf(student.createdAt) > day) return null;
  const history = student.classHistory || [];
  // No history exists before rollout. Recorded rolls always override this fallback.
  let cls = history.length ? history[0].fromClass : student.classAssigned;
  for (const entry of history) {
    if (entry.effectiveDate > day) break;
    cls = entry.toClass;
  }
  return cls;
}

async function roster(cls, date) {
  const day = dayOf(date);
  const rolls = await StudentAttendance.find({ vbsYear: cls.year, date: day })
    .select('class records.student').lean();
  const recorded = new Map();
  const savedIds = [];
  for (const roll of rolls) {
    for (const row of roll.records) {
      recorded.set(String(row.student), String(roll.class));
      if (String(roll.class) === String(cls._id)) savedIds.push(row.student);
    }
  }
  // Include legacy marks even when there is no corresponding transfer log.
  const candidates = await Student.find({
    vbsYear: cls.year,
    $or: [{ classAssigned: cls._id }, { 'classHistory.fromClass': cls._id }, { _id: { $in: savedIds } }],
  }).select('name grade studentId createdAt isActive classAssigned classHistory').sort({ studentId: 1 }).lean();
  return candidates.filter(s => {
    const saved = recorded.get(String(s._id));
    if (saved) return saved === String(cls._id);
    return s.isActive && String(classAt(s, day)) === String(cls._id);
  }).map(({ _id, name, studentId, grade }) => ({ _id, name, studentId, grade }));
}

function validateMarks(rows, field) {
  if (!Array.isArray(rows) || !rows.length) invalid('Provide attendance records');
  const ids = new Set();
  for (const row of rows) {
    if (typeof row?.studentId !== 'string' || !/^[a-f0-9]{24}$/.test(row.studentId) || !['present', 'absent'].includes(row[field])) {
      invalid('Mark each student present or absent');
    }
    if (ids.has(row.studentId)) invalid('Duplicate student in attendance');
    ids.add(row.studentId);
  }
  return ids;
}

async function checkRoster(cls, date, ids, complete) {
  const eligible = new Set((await roster(cls, date)).map(s => String(s._id)));
  if ((complete && eligible.size !== ids.size) || [...ids].some(id => !eligible.has(id))) {
    invalid('Attendance does not match the eligible roster. Refresh the class and review each student.', 409);
  }
}

module.exports = { invalid, dayOf, destination, changeFor, roster, validateMarks, checkRoster };
