const { StudentAttendance } = require('../models/Attendance');
const Student = require('../models/Student');
const Class = require('../models/Class');
const { validateMarks, checkRoster, dayOf, invalid, destination } = require('../services/enrollmentService');
const { Teacher } = require('../models/TeacherVolunteer');
const {
  checkAttendanceWindow,
  isWithinVBSSchedule,
  normalizeToISTMidnight,
  getTodayISTString,
} = require('../services/attendanceWindowService');

// @desc    Get student attendance records
// @route   GET /api/attendance/students
// @access  Admin, Viewer, Editor, Teacher (own class)
const getStudentAttendance = async (req, res, next) => {
  try {
    const { date, startDate, endDate, classId, vbsYear } = req.query;
    const filter = {};

    if (vbsYear) filter.vbsYear = Number(vbsYear);
    if (classId) filter.class = classId;

    if (date) {
      filter.date = normalizeToISTMidnight(date);
    } else if (startDate || endDate) {
      filter.date = {};
      if (startDate) filter.date.$gte = normalizeToISTMidnight(startDate);
      if (endDate) filter.date.$lte = normalizeToISTMidnight(endDate);
    }

    // Teacher: restrict to own class only
    if (req.user.role === 'teacher') {
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (!teacher?.classAssigned) return res.json({ success: true, count: 0, data: [] });
      filter.class = teacher.classAssigned;
    }

    const records = await StudentAttendance.find(filter)
      .populate('class', 'name category')
      .populate('submittedBy', 'name role')
      .populate({ path: 'records.student', select: 'name studentId grade' })
      .sort({ date: -1 });

    res.json({ success: true, count: records.length, data: records });
  } catch (err) { next(err); }
};

// @desc    Submit student attendance
// @route   POST /api/attendance/students
// @access  Teacher, Admin, Editor (with restrictions)
const submitStudentAttendance = async (req, res, next) => {
  try {
    const { date, classId, records } = req.body;

    if (!date || !classId || !records?.length) {
      return res.status(400).json({ success: false, message: 'date, classId, and records are required' });
    }

    const attendanceDate = dayOf(date);
    const ids = validateMarks(records, 'status');

    // Validate not in future (compare IST dates)
    const todayIST = normalizeToISTMidnight(new Date());
    if (attendanceDate > todayIST) {
      return res.status(400).json({ success: false, message: 'Cannot submit attendance for future dates' });
    }

    // Validate within VBS schedule
    const scheduleCheck = await isWithinVBSSchedule(attendanceDate);
    if (!scheduleCheck.valid) {
      return res.status(400).json({ success: false, message: scheduleCheck.message });
    }

    // ── Time window check for teachers AND editors ──────────────────
    if (req.user.role === 'teacher') {
      // Verify teacher owns this class
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (!teacher || teacher.classAssigned?.toString() !== classId) {
        return res.status(403).json({
          success: false,
          message: 'You can only submit attendance for your assigned class',
        });
      }

      // Only enforce time window for today's attendance
      const isToday = attendanceDate.getTime() === todayIST.getTime();
      if (isToday) {
        const windowCheck = await checkAttendanceWindow();
        if (!windowCheck.allowed) {
          return res.status(400).json({ success: false, message: windowCheck.message });
        }
      }

      // Prevent duplicate submission
      const existing = await StudentAttendance.findOne({ date: attendanceDate, class: classId });
      if (existing) {
        return res.status(400).json({ success: false, message: 'Attendance already submitted for this date' });
      }
    }

    // ── Editor restrictions ─────────────────────────────────────────
    // Editors can submit for any class, but only today within the window
    if (req.user.role === 'editor') {
      // Editors can only submit for today
      const isToday = attendanceDate.getTime() === todayIST.getTime();
      if (!isToday) {
        return res.status(400).json({
          success: false,
          message: 'Editors can only submit attendance for today',
        });
      }

      // Enforce time window (same as teachers)
      const windowCheck = await checkAttendanceWindow();
      if (!windowCheck.allowed) {
        return res.status(400).json({ success: false, message: windowCheck.message });
      }

      // Prevent duplicate submission (editors cannot overwrite existing records)
      const existing = await StudentAttendance.findOne({ date: attendanceDate, class: classId });
      if (existing) {
        return res.status(400).json({
          success: false,
          message: 'Attendance already submitted for this class and date. Contact admin to modify.',
        });
      }
    }

    const cls = await destination(classId, scheduleCheck.vbsYear);
    await checkRoster(cls, attendanceDate, ids, true);

    const attendance = await StudentAttendance.create({
      date: attendanceDate,
      class: classId,
      vbsYear: scheduleCheck.vbsYear,
      submittedBy: req.user._id,
      submittedByName: req.user.name,
      submittedByRole: req.user.role,
      rosterChecked: true,
      records: records.map((r) => ({ student: r.studentId, status: r.status })),
    });

    await attendance.populate([
      { path: 'class', select: 'name category' },
      { path: 'records.student', select: 'name studentId' },
    ]);

    res.status(201).json({
      success: true,
      message: 'Attendance submitted successfully',
      data: attendance,
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'Attendance already exists for this class or student on this date',
      });
    }
    next(err);
  }
};

// @desc    Admin modify student attendance (with full audit trail)
// @route   PUT /api/attendance/students/:id/modify
// @access  Admin only
const modifyStudentAttendance = async (req, res, next) => {
  try {
    const { changes, reason } = req.body;
    if (!changes?.length) {
      return res.status(400).json({ success: false, message: 'No changes provided' });
    }

    validateMarks(changes, 'newStatus');
    if (typeof reason !== 'string' || !reason.trim()) invalid('Provide a correction reason');
    const attendance = await StudentAttendance.findById(req.params.id);
    if (!attendance) {
      return res.status(404).json({ success: false, message: 'Attendance record not found' });
    }

    // Correct existing historical marks even after transfer or archival. Only
    // newly added rows must be eligible on the roll date.
    const byId = new Map(attendance.records.map(r => [String(r.student), r]));
    const additions = new Set(changes.map(c => c.studentId).filter(id => !byId.has(id)));
    if (additions.size) {
      const cls = await destination(attendance.class, attendance.vbsYear);
      await checkRoster(cls, attendance.date, additions, false);
      attendance.rosterChecked = true;
    }
    const people = await Student.find({ _id: { $in: changes.map(c => c.studentId) } }).select('name');
    const names = new Map(people.map(s => [String(s._id), s.name]));
    const auditChanges = [];
    for (const { studentId, newStatus } of changes) {
      const row = byId.get(studentId);
      if (row?.status === newStatus) continue;
      auditChanges.push({
        entityId: studentId, entityName: names.get(studentId) || 'Unknown',
        previousStatus: row?.status || 'not_recorded', newStatus,
      });
      if (row) row.status = newStatus;
      else attendance.records.push({ student: studentId, status: newStatus });
    }

    if (auditChanges.length === 0) {
      return res.status(400).json({ success: false, message: 'No actual changes detected' });
    }

    attendance.isModified = true;
    attendance.modificationHistory.push({
      modifiedBy: req.user._id,
      modifiedByName: req.user.name,
      modifiedAt: new Date(),
      changes: auditChanges,
      reason: reason?.trim() || 'No reason specified',
    });

    await attendance.save();
    await attendance.populate('records.student', 'name studentId');

    res.json({
      success: true,
      message: `Attendance modified. ${auditChanges.length} record(s) updated.`,
      data: attendance,
    });
  } catch (err) { next(err); }
};

// @desc    Admin delete student attendance record
// @route   DELETE /api/attendance/students/:id
// @access  Admin only
const deleteStudentAttendance = async (req, res, next) => {
  try {
    const record = await StudentAttendance.findByIdAndDelete(req.params.id);
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, message: 'Attendance record deleted' });
  } catch (err) { next(err); }
};

// @desc    Get attendance window status (IST-aware)
// @route   GET /api/attendance/window-status
// @access  Private
const getWindowStatus = async (req, res, next) => {
  try {
    const status = await checkAttendanceWindow();
    res.json({ success: true, data: status });
  } catch (err) { next(err); }
};

// @desc    Get today's attendance summary
// @route   GET /api/attendance/today-summary
// @access  Admin, Editor, Viewer
const getTodaySummary = async (req, res, next) => {
  try {
    const todayIST = normalizeToISTMidnight(new Date());
    const { vbsYear } = req.query;

    const settings = await require('../models/Settings').findOne({ isActive: true });
    const activeYear = vbsYear ? Number(vbsYear) : settings?.year;
    const yearFilter = activeYear ? { vbsYear: activeYear } : {};

    const [submitted, classes] = await Promise.all([
      StudentAttendance.find({ date: todayIST, ...yearFilter })
        .populate('class', 'name category')
        .populate('submittedBy', 'name'),
      Class.find({ archivedAt: null, ...(activeYear ? { year: activeYear } : {}) }),
    ]);

    const submittedClassIds = submitted.map((s) => s.class?._id?.toString());
    const pending = classes.filter((c) => !submittedClassIds.includes(c._id.toString()));

    const totalPresent = submitted.reduce(
      (sum, s) => sum + s.records.filter((r) => r.status === 'present').length,
      0
    );
    const totalAbsent = submitted.reduce(
      (sum, s) => sum + s.records.filter((r) => r.status === 'absent').length,
      0
    );

    res.json({
      success: true,
      data: {
        date: todayIST,
        submitted: submitted.length,
        pending: pending.length,
        pendingClasses: pending,
        totalPresent,
        totalAbsent,
        attendanceRate:
          totalPresent + totalAbsent > 0
            ? Math.round((totalPresent / (totalPresent + totalAbsent)) * 100)
            : 0,
        records: submitted,
      },
    });
  } catch (err) { next(err); }
};

module.exports = {
  getStudentAttendance,
  submitStudentAttendance,
  modifyStudentAttendance,
  deleteStudentAttendance,
  getWindowStatus,
  getTodaySummary,
};
