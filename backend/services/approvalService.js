const { StagingStudent, StagingTeacher, StagingVolunteer } = require('../models/Staging');
const Student = require('../models/Student');
const Settings = require('../models/Settings');
const { Teacher, Volunteer } = require('../models/TeacherVolunteer');
const { generateStudentId } = require('./studentIdService');
const { notifyEntryApproved, notifyEntryRejected } = require('./notificationService');
const { pick, literal } = require('../middleware/validate');
const { workflow, fail } = require('./workflow');

const types = {
  student: [StagingStudent, Student, 'name gender grade religion christianDenomination contactNumber sameAsContact whatsappNumber parentName village schoolName'],
  teacher: [StagingTeacher, Teacher, 'name contactNumber email dateOfBirth yearsOfExperience qualification'],
  volunteer: [StagingVolunteer, Volunteer, 'name contactNumber email dateOfBirth role shift notes'],
};

function approvalHandlers(kind) {
  const [Staging, Target, fields] = types[kind];

  async function decide(id, actor, edits, reason) {
    const result = await workflow('registration', async undo => {
      const staged = await Staging.findById(id).lean();
      if (!staged) fail('Entry already processed or not found', 404);
      let record;
      if (!reason) {
        const data = pick(staged, fields);
        if (kind === 'student') {
          const active = await Settings.findOne({ isActive: true });
          if (active?.year !== staged.vbsYear) fail('Activate the original VBS year before approving this student');
          for (const [key, value] of Object.entries(pick(edits, fields))) {
            if (value !== undefined && value !== null && value !== '') data[key] = value;
          }
          if (!Student.GRADE_TO_CATEGORY[data.grade]) fail('Invalid grade', 400);
          data.vbsYear = staged.vbsYear;
          if (data.religion !== 'Christian') delete data.christianDenomination;
          if (data.sameAsContact) data.whatsappNumber = data.contactNumber;
        }
        const identity = {
          name: { $regex: '^' + literal(data.name.trim()) + '$', $options: 'i' },
          contactNumber: data.contactNumber?.trim() || null,
        };
        if (kind === 'student') identity.vbsYear = staged.vbsYear;
        if (await Target.exists(identity)) fail('Possible duplicate. Review the existing registration.');
        if (kind === 'student') data.studentId = await generateStudentId(data.grade, staged.vbsYear);

        // The staging ID provides a stable identity even after an interrupted retry.
        record = await Target.create({
          ...data, _id: staged._id, createdBy: staged.createdBy, approvedBy: actor, approvedAt: new Date(),
        });
        undo(() => Target.deleteOne({ _id: record._id, approvedBy: actor, updatedAt: record.updatedAt }));
      }
      const consumed = await Staging.deleteOne({ _id: staged._id, updatedAt: staged.updatedAt });
      if (!consumed.deletedCount) fail('Entry changed. Refresh the queue.');
      return { staged, record };
    });
    const { staged, record } = result;
    if (reason) await notifyEntryRejected(staged.createdBy, kind, staged.name, reason);
    else await notifyEntryApproved(staged.createdBy, kind, record.name);
    return record;
  }

  return {
    async approve(req, res, next) {
      try {
        const data = await decide(req.params.id, req.user._id, req.body || {});
        res.status(201).json({ success: true, data, message: data.studentId ? 'Student approved. ID: ' + data.studentId : 'Entry approved' });
      } catch (err) { next(err); }
    },
    async reject(req, res, next) {
      try {
        const reason = req.body.reason;
        if (typeof reason !== 'string' || !reason.trim()) fail('Rejection reason required', 400);
        await decide(req.params.id, req.user._id, {}, reason.trim());
        res.json({ success: true, message: 'Entry rejected' });
      } catch (err) { next(err); }
    },
    async bulk(req, res, next) {
      try {
        const { ids } = req.body;
        if (!ids?.length) fail('Select at least one entry', 400);
        const approved = [], failed = [];
        for (const id of new Set(ids)) {
          try {
            const record = await decide(id, req.user._id, {});
            approved.push({ id, name: record.name, studentId: record.studentId });
          } catch (err) {
            failed.push({ id, reason: err.statusCode && err.statusCode < 500 ? err.message : 'Could not approve this entry' });
          }
        }
        res.json({ success: true, data: { approved, failed }, message: approved.length + ' approved, ' + failed.length + ' failed' });
      } catch (err) { next(err); }
    },
  };
}

module.exports = approvalHandlers;
