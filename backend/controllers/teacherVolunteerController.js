const { saveAssignment, removeAssignment } = require('../services/teacherAssignment');
const { literal, pick } = require('../middleware/validate');
const { Teacher, Volunteer } = require('../models/TeacherVolunteer');
const { StagingTeacher, StagingVolunteer } = require('../models/Staging');
const {
  notifyPendingVerification,
} = require('../services/notificationService');

// ─── TEACHER CONTROLLER ────────────────────────────────────────────

const getTeachers = async (req, res, next) => {
  try {
    const { search, isActive, classAssigned } = req.query;
    const filter = req.user.role === 'teacher' ? { user: req.user._id } : {};
    if (isActive !== undefined) filter.isActive = isActive === 'true';
    if (classAssigned) filter.classAssigned = classAssigned;
    if (search) {
      filter.$or = [
        { name: { $regex: literal(search), $options: 'i' } },
        ...(req.user.role === 'admin' ? [{ contactNumber: { $regex: literal(search), $options: 'i' } }] : []),
      ];
    }

    const teachers = await Teacher.find(filter)
      .populate('classAssigned', 'name category year')
      .populate('user', 'userID name isActive')
      .populate('createdBy', 'name')
      .sort({ name: 1 });

    res.json({ success: true, count: teachers.length, data: teachers });
  } catch (err) { next(err); }
};

const getTeacher = async (req, res, next) => {
  try {
    const teacher = await Teacher.findOne({
      _id: req.params.id, ...(req.user.role === 'teacher' ? { user: req.user._id } : {}),
    })
      .populate('classAssigned', 'name category year')
      .populate('user', 'userID name isActive lastLogin');
    if (!teacher) return res.status(404).json({ success: false, message: 'Teacher not found' });
    res.json({ success: true, data: teacher });
  } catch (err) { next(err); }
};

const createTeacher = async (req, res, next) => {
  try {
    const data = { ...pick(req.body, 'name contactNumber email dateOfBirth yearsOfExperience qualification user classAssigned isActive'), createdBy: req.user._id };

    if (req.user.role === 'editor') {
      const staged = await StagingTeacher.create(data);
      await notifyPendingVerification('teacher', data.name, req.user.name);
      return res.status(201).json({
        success: true,
        message: 'Teacher submitted for approval',
        data: staged,
        staged: true,
      });
    }

    const teacher = await saveAssignment(Teacher, null, data);
    res.status(201).json({ success: true, message: 'Teacher created', data: teacher });
  } catch (err) { next(err); }
};

const updateTeacher = async (req, res, next) => {
  try {
    const teacher = await saveAssignment(Teacher, req.params.id, pick(req.body,
      'name contactNumber email dateOfBirth yearsOfExperience qualification user classAssigned isActive'));
    res.json({ success: true, message: 'Teacher updated', data: teacher });
  } catch (err) { next(err); }
};

const deleteTeacher = async (req, res, next) => {
  try {
    await removeAssignment(Teacher, req.params.id);
    res.json({ success: true, message: 'Teacher deleted' });
  } catch (err) { next(err); }
};

const assignTeacherToClass = async (req, res, next) => {
  try {
    const { classId } = req.body;
    if (!classId) return res.status(400).json({ success: false, message: 'Choose a class' });
    const teacher = await saveAssignment(Teacher, req.params.id, { classAssigned: classId });
    res.json({ success: true, message: teacher.name + ' assigned to ' + teacher.classAssigned.name, data: teacher });
  } catch (err) { next(err); }
};

// ─── TEACHER STAGING ───────────────────────────────────────────────

const getStagingTeachers = async (req, res, next) => {
  try {
    const filter = req.user.role === 'editor' ? { createdBy: req.user._id } : {};
    const teachers = await StagingTeacher.find(filter)
      .populate('createdBy', 'name userID')
      .sort({ createdAt: -1 });
    res.json({ success: true, count: teachers.length, data: teachers });
  } catch (err) { next(err); }
};

const {
  approve: approveStagedTeacher, reject: rejectStagedTeacher, bulk: bulkApproveStagedTeachers,
} = require('../services/approvalService')('teacher');

const getVolunteers = async (req, res, next) => {
  try {
    const { search, isActive, role, shift } = req.query;
    const filter = {};
    if (isActive !== undefined) filter.isActive = isActive === 'true';
    if (role) filter.role = { $regex: literal(role), $options: 'i' };
    if (shift) filter.shift = shift;
    if (search) {
      filter.$or = [
        { name: { $regex: literal(search), $options: 'i' } },
        { role: { $regex: literal(search), $options: 'i' } },
      ];
    }

    const volunteers = await Volunteer.find(filter)
      .populate('createdBy', 'name')
      .sort({ name: 1 });
    res.json({ success: true, count: volunteers.length, data: volunteers });
  } catch (err) { next(err); }
};

const getVolunteer = async (req, res, next) => {
  try {
    const v = await Volunteer.findById(req.params.id);
    if (!v) return res.status(404).json({ success: false, message: 'Volunteer not found' });
    res.json({ success: true, data: v });
  } catch (err) { next(err); }
};

const createVolunteer = async (req, res, next) => {
  try {
    const data = { ...pick(req.body, 'name contactNumber email dateOfBirth role shift isActive notes'), createdBy: req.user._id };

    if (req.user.role === 'editor') {
      const staged = await StagingVolunteer.create(data);
      await notifyPendingVerification('volunteer', data.name, req.user.name);
      return res.status(201).json({
        success: true,
        message: 'Volunteer submitted for approval',
        data: staged,
        staged: true,
      });
    }

    const volunteer = await Volunteer.create(data);
    res.status(201).json({ success: true, message: 'Volunteer created', data: volunteer });
  } catch (err) { next(err); }
};

const updateVolunteer = async (req, res, next) => {
  try {
    const v = await Volunteer.findByIdAndUpdate(req.params.id, pick(req.body, 'name contactNumber email dateOfBirth role shift isActive notes'), {
      new: true,
      runValidators: true,
    });
    if (!v) return res.status(404).json({ success: false, message: 'Volunteer not found' });
    res.json({ success: true, message: 'Volunteer updated', data: v });
  } catch (err) { next(err); }
};

const deleteVolunteer = async (req, res, next) => {
  try {
    const v = await Volunteer.findByIdAndDelete(req.params.id);
    if (!v) return res.status(404).json({ success: false, message: 'Volunteer not found' });
    res.json({ success: true, message: 'Volunteer deleted' });
  } catch (err) { next(err); }
};

// ─── VOLUNTEER STAGING ─────────────────────────────────────────────

const getStagingVolunteers = async (req, res, next) => {
  try {
    const filter = req.user.role === 'editor' ? { createdBy: req.user._id } : {};
    const volunteers = await StagingVolunteer.find(filter)
      .populate('createdBy', 'name userID')
      .sort({ createdAt: -1 });
    res.json({ success: true, count: volunteers.length, data: volunteers });
  } catch (err) { next(err); }
};

// FIX: Spread only known Volunteer fields
const {
  approve: approveStagedVolunteer, reject: rejectStagedVolunteer, bulk: bulkApproveStagedVolunteers,
} = require('../services/approvalService')('volunteer');

module.exports = {
  getTeachers, getTeacher, createTeacher, updateTeacher, deleteTeacher, assignTeacherToClass,
  getStagingTeachers, approveStagedTeacher, rejectStagedTeacher, bulkApproveStagedTeachers,
  getVolunteers, getVolunteer, createVolunteer, updateVolunteer, deleteVolunteer,
  getStagingVolunteers, approveStagedVolunteer, rejectStagedVolunteer, bulkApproveStagedVolunteers,
};