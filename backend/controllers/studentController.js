const { literal } = require('../middleware/validate');
const { changeFor, destination, invalid } = require('../services/enrollmentService');
const Student = require('../models/Student');
const { StagingStudent } = require('../models/Staging');
const Class = require('../models/Class');
const Settings = require('../models/Settings');
const { generateStudentId } = require('../services/studentIdService');
const { notifyPendingVerification } = require('../services/notificationService');

const GRADE_TO_CATEGORY = {
  PreKG: 'Beginner', LKG: 'Beginner', UKG: 'Beginner',
  '1': 'Beginner', '2': 'Beginner',
  '3': 'Primary', '4': 'Primary', '5': 'Primary',
  '6': 'Junior', '7': 'Junior', '8': 'Junior',
  '9': 'Inter', '10': 'Inter', '11': 'Inter', '12': 'Inter',
};

const buildStudentFilter = (query) => {
  const { search, grade, category, village, classAssigned, vbsYear, isActive, religion } = query;
  const filter = {};
  if (vbsYear) filter.vbsYear = Number(vbsYear);
  if (grade) filter.grade = grade;
  if (category) filter.category = category;
  if (village) filter.village = { $regex: literal(village), $options: 'i' };
  if (isActive !== undefined) filter.isActive = isActive === 'true';
  if (religion) filter.religion = religion;

  // Handle classAssigned filter: 'unassigned' = null, otherwise ObjectId
  if (classAssigned === 'unassigned') {
    filter.classAssigned = null;
  } else if (classAssigned) {
    filter.classAssigned = classAssigned;
  }

  if (search) {
    filter.$or = [
      { name: { $regex: literal(search), $options: 'i' } },
      { studentId: { $regex: literal(search), $options: 'i' } },
      { parentName: { $regex: literal(search), $options: 'i' } },
      { village: { $regex: literal(search), $options: 'i' } },
      { contactNumber: { $regex: literal(search), $options: 'i' } },
    ];
  }
  return filter;
};

const buildStudentData = (body) => {
  const data = {
    name: body.name,
    gender: body.gender,
    grade: body.grade,
    category: GRADE_TO_CATEGORY[body.grade],
    religion: body.religion || 'Christian',
    christianDenomination: body.religion === 'Christian' ? body.christianDenomination : undefined,
    contactNumber: body.contactNumber,
    sameAsContact: body.sameAsContact || false,
    whatsappNumber: body.sameAsContact ? body.contactNumber : body.whatsappNumber,
    parentName: body.parentName,
    village: body.village,
    schoolName: body.schoolName,
  };

  // Handle classAssigned — allow null to unset
  if (body.classAssigned !== undefined) {
    data.classAssigned = body.classAssigned || null;
  }

  return data;
};

// @desc    Get all students
const getStudents = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    const filter = buildStudentFilter(req.query);
    if (req.user.role !== 'admin' && filter.$or) {
      filter.$or = filter.$or.filter(term => !term.contactNumber && !term.parentName);
    }
    const canReport = ['admin', 'viewer'].includes(req.user.role);
    if (req.user.role === 'admin' && req.query.archived === 'true') {
      filter.isActive = false;
      filter.archivedAt = { $ne: null };
    } else if (!(canReport && req.query.includeArchived === 'true') && filter.isActive === undefined) {
      filter.isActive = true;
    }

    if (req.user.role === 'teacher') {
      const { Teacher } = require('../models/TeacherVolunteer');
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (!teacher?.classAssigned) {
        return res.json({ success: true, count: 0, total: 0, pages: 0, currentPage: page, data: [] });
      }
      filter.classAssigned = teacher.classAssigned;
      delete filter.category;
      delete filter.religion;
    }

    const [students, total] = await Promise.all([
      Student.find(filter)
        .populate('classAssigned', 'name category')
        .populate('createdBy', 'name userID')
        .sort({ studentId: 1 })
        .skip(skip)
        .limit(limit),
      Student.countDocuments(filter),
    ]);

    res.json({
      success: true, count: students.length, total,
      pages: Math.ceil(total / limit), currentPage: page, data: students,
    });
  } catch (err) { next(err); }
};

const getStudent = async (req, res, next) => {
  try {
    const student = await Student.findById(req.params.id)
      .populate('classAssigned', 'name category year')
      .populate('createdBy', 'name userID');
    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    if (req.user.role === 'teacher') {
      const { Teacher } = require('../models/TeacherVolunteer');
      const teacher = await Teacher.findOne({ user: req.user._id });
      if (!teacher?.classAssigned || student.classAssigned?._id?.toString() !== teacher.classAssigned.toString()) {
        return res.status(403).json({ success: false, message: 'Access denied. Not in your class.' });
      }
    }
    res.json({ success: true, data: student });
  } catch (err) { next(err); }
};

const createStudent = async (req, res, next) => {
  try {
    const settings = await Settings.findOne({ isActive: true });
    if (!settings) return res.status(400).json({ success: false, message: 'No active VBS year configured' });

    const studentData = { ...buildStudentData(req.body), vbsYear: settings.year, createdBy: req.user._id };

    if (req.user.role === 'editor') {
      const staged = await StagingStudent.create(studentData);
      await notifyPendingVerification('student', studentData.name, req.user.name);
      return res.status(201).json({ success: true, message: 'Student submitted for admin approval', data: staged, staged: true });
    }

    if (studentData.classAssigned) {
      await destination(studentData.classAssigned, settings.year);
      studentData.classHistory = [changeFor({}, studentData.classAssigned, req.user, 'Registered')];
    }
    const studentId = await generateStudentId(studentData.grade, settings.year);
    const student = await Student.create({ ...studentData, studentId });
    res.status(201).json({ success: true, message: 'Student created successfully', data: student });
  } catch (err) { next(err); }
};

const updateStudent = async (req, res, next) => {
  try {
    const student = await Student.findById(req.params.id);
    if (!student) return res.status(404).json({ success: false, message: 'Student not found' });

    if (!student.isActive) invalid('Restore the student before editing', 409);
    // Partial edits (especially unassignment) must preserve contact and religion fields.
    const updateData = buildStudentData({ ...student.toObject(), ...req.body });
    const update = { $set: updateData };
    if (req.body.classAssigned !== undefined) {
      if (updateData.classAssigned) await destination(updateData.classAssigned, student.vbsYear);
      const entry = changeFor(student, updateData.classAssigned, req.user, req.body.reason);
      if (entry) update.$push = { classHistory: entry };
    } else {
      delete updateData.classAssigned;
    }
    const updated = await Student.findOneAndUpdate(
      { _id: student._id, isActive: true, classAssigned: student.classAssigned, updatedAt: student.updatedAt },
      update, { new: true, runValidators: true }
    ).populate('classAssigned', 'name category');
    if (!updated) invalid('Student changed. Refresh and retry.', 409);
    res.json({ success: true, message: 'Student updated', data: updated });
  } catch (err) { next(err); }
};

// Every registration and its enrollment log are updated together, including bulk edits.
async function updateRegistrations(ids, user, classId, reason, archive = false) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) invalid('Provide unique student IDs');
  const students = await Student.find({ _id: { $in: ids }, isActive: true });
  if (students.length !== ids.length) invalid('Some students are missing or archived', 409);
  const cls = archive ? null : await destination(classId, students[0].vbsYear);
  if (cls && students.some(s => s.vbsYear !== cls.year)) invalid('Cannot mix VBS years');
  const writes = [];
  for (const s of students) {
    const target = cls?._id || null;
    const entry = changeFor(s, target, user, reason);
    if (!entry && !archive) continue;
    const update = { $set: { classAssigned: target } };
    if (archive) Object.assign(update.$set, { isActive: false, archivedAt: new Date(), archivedBy: user._id });
    if (entry) update.$push = { classHistory: entry };
    writes.push({ updateOne: {
      filter: { _id: s._id, classAssigned: s.classAssigned, isActive: true, updatedAt: s.updatedAt },
      update,
    } });
  }
  if (writes.length) {
    const result = await Student.bulkWrite(writes);
    if (result.matchedCount !== writes.length) invalid('Some students changed. Refresh and review the selection.', 409);
  }
  return { cls, students };
}

const deleteStudent = async (req, res, next) => {
  try {
    await updateRegistrations([req.params.id], req.user, null, 'Archived', true);
    res.json({ success: true, message: 'Student archived' });
  } catch (err) { next(err); }
};

const bulkDeleteStudents = async (req, res, next) => {
  try {
    const { students } = await updateRegistrations(req.body.ids, req.user, null, 'Archived', true);
    res.json({ success: true, message: students.length + ' students archived' });
  } catch (err) { next(err); }
};

const restoreStudent = async (req, res, next) => {
  try {
    const student = await Student.findOneAndUpdate(
      { _id: req.params.id, isActive: false, archivedAt: { $ne: null } },
      { $set: { isActive: true }, $unset: { archivedAt: 1, archivedBy: 1 } }, { new: true }
    );
    if (!student) invalid('Archived student not found', 404);
    res.json({ success: true, message: 'Restored. Assign a class to resume attendance.', data: student });
  } catch (err) { next(err); }
};

const bulkAllocate = async (req, res, next) => {
  try {
    const { studentIds, classId } = req.body;
    if (!classId) invalid('Choose a class');
    const { cls, students: updatedStudents } = await updateRegistrations(studentIds, req.user, classId, req.body.reason);
    const { CLASS_GRADE_RANGES } = Class;
    const allowedGrades = CLASS_GRADE_RANGES[cls.category];
    const mismatched = updatedStudents.filter(s => !allowedGrades.includes(s.grade));

    res.json({
      success: true,
      message: `${studentIds.length} students allocated to ${cls.name}${mismatched.length > 0 ? ` (${mismatched.length} grade mismatch warnings)` : ''}`,
      data: { allocated: studentIds.length, mismatched: mismatched.map(s => ({ name: s.name, grade: s.grade })) }
    });
  } catch (err) { next(err); }
};

// ─── STAGING ──────────────────────────────────────────────────────

const getStagingStudents = async (req, res, next) => {
  try {
    const filter = {};
    if (req.user.role === 'editor') filter.createdBy = req.user._id;
    const students = await StagingStudent.find(filter).populate('createdBy', 'name userID').sort({ createdAt: -1 });
    res.json({ success: true, count: students.length, data: students });
  } catch (err) { next(err); }
};

const approveStagedStudent = async (req, res, next) => {
  try {
    const staged = await StagingStudent.findById(req.params.id).populate('createdBy');
    if (!staged) return res.status(404).json({ success: false, message: 'Staged student not found' });

    const settings = await Settings.findOne({ isActive: true });
    if (!settings) return res.status(400).json({ success: false, message: 'No active VBS year' });

    const overrides = req.body || {};
    const finalGrade = overrides.grade || staged.grade;
    const finalCategory = GRADE_TO_CATEGORY[finalGrade];

    // Duplicate check
    const nameToCheck = overrides.name || staged.name;
    const existing = await Student.findOne({
      name: { $regex: `^${literal(nameToCheck.trim())}$`, $options: 'i' },
      contactNumber: staged.contactNumber,
      vbsYear: settings.year,
    });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Possible duplicate: "${existing.name}" (${existing.studentId}) already exists.`,
        data: { existingStudentId: existing.studentId }
      });
    }

    const studentId = await generateStudentId(finalGrade, settings.year);
    const sameAsContact = overrides.sameAsContact ?? staged.sameAsContact;

    const student = await Student.create({
      studentId,
      name: overrides.name || staged.name,
      gender: overrides.gender || staged.gender,
      grade: finalGrade,
      category: finalCategory,
      religion: overrides.religion || staged.religion,
      christianDenomination: (overrides.religion || staged.religion) === 'Christian'
        ? (overrides.christianDenomination || staged.christianDenomination) : undefined,
      contactNumber: overrides.contactNumber || staged.contactNumber,
      sameAsContact,
      whatsappNumber: sameAsContact
        ? (overrides.contactNumber || staged.contactNumber)
        : (overrides.whatsappNumber || staged.whatsappNumber),
      parentName: overrides.parentName || staged.parentName,
      village: overrides.village || staged.village,
      schoolName: overrides.schoolName || staged.schoolName,
      vbsYear: settings.year,
      createdBy: staged.createdBy._id,
      approvedBy: req.user._id,
      approvedAt: new Date(),
    });

    const { notifyEntryApproved } = require('../services/notificationService');
    await notifyEntryApproved(staged.createdBy._id, 'student', staged.name);
    await StagingStudent.findByIdAndDelete(req.params.id);

    res.status(201).json({ success: true, message: `Student approved. ID: ${studentId}`, data: student });
  } catch (err) { next(err); }
};

const rejectStagedStudent = async (req, res, next) => {
  try {
    const { reason } = req.body;
    if (!reason) return res.status(400).json({ success: false, message: 'Rejection reason is required' });
    const staged = await StagingStudent.findById(req.params.id).populate('createdBy');
    if (!staged) return res.status(404).json({ success: false, message: 'Staged student not found' });
    const { notifyEntryRejected } = require('../services/notificationService');
    await notifyEntryRejected(staged.createdBy._id, 'student', staged.name, reason);
    await StagingStudent.findByIdAndDelete(req.params.id);
    res.json({ success: true, message: 'Student entry rejected' });
  } catch (err) { next(err); }
};

const bulkApproveStagedStudents = async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!ids?.length) return res.status(400).json({ success: false, message: 'No IDs provided' });
    const settings = await Settings.findOne({ isActive: true });
    if (!settings) return res.status(400).json({ success: false, message: 'No active VBS year' });

    const results = { approved: [], failed: [] };
    const { notifyEntryApproved } = require('../services/notificationService');

    for (const id of ids) {
      try {
        const staged = await StagingStudent.findById(id).populate('createdBy');
        if (!staged) { results.failed.push({ id, reason: 'Not found' }); continue; }
        const finalCategory = GRADE_TO_CATEGORY[staged.grade];
        const studentId = await generateStudentId(staged.grade, settings.year);
        const student = await Student.create({
          studentId, name: staged.name, gender: staged.gender,
          grade: staged.grade, category: finalCategory,
          religion: staged.religion, christianDenomination: staged.christianDenomination,
          contactNumber: staged.contactNumber, sameAsContact: staged.sameAsContact,
          whatsappNumber: staged.whatsappNumber, parentName: staged.parentName,
          village: staged.village, schoolName: staged.schoolName,
          vbsYear: settings.year, createdBy: staged.createdBy._id,
          approvedBy: req.user._id, approvedAt: new Date(),
        });
        await notifyEntryApproved(staged.createdBy._id, 'student', staged.name);
        await StagingStudent.findByIdAndDelete(id);
        results.approved.push({ id, studentId, name: student.name });
      } catch (e) { results.failed.push({ id, reason: e.code === 11000 ? 'Duplicate record' : 'Could not save this record' }); }
    }

    res.json({
      success: true,
      message: `${results.approved.length} approved, ${results.failed.length} failed`,
      data: results
    });
  } catch (err) { next(err); }
};

module.exports = {
  getStudents, getStudent, createStudent, updateStudent, deleteStudent,
  restoreStudent, bulkDeleteStudents, bulkAllocate,
  getStagingStudents, approveStagedStudent, rejectStagedStudent, bulkApproveStagedStudents,
};