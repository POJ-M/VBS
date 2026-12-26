const Class = require('../models/Class');
const { Teacher } = require('../models/TeacherVolunteer');
const { workflow, fail } = require('./workflow');

function relationship(Model) {
  return Model === Class
    ? { Other: Teacher, key: 'teacher', inverse: 'classAssigned', fields: 'name' }
    : { Other: Class, key: 'classAssigned', inverse: 'teacher', fields: 'name category' };
}

async function changeLink(doc, key, value, undo) {
  const before = doc[key] || null;
  if (String(before) === String(value)) return;
  const Model = doc.constructor;
  const result = await Model.updateOne({ _id: doc._id, [key]: before }, { [key]: value });
  if (!result.matchedCount) fail('Assignment changed. Please reload.');
  undo(() => Model.updateOne({ _id: doc._id, [key]: value }, { [key]: before }));
}

async function sync(doc, other, undo) {
  const Model = doc.constructor;
  const { Other, key, inverse } = relationship(Model);
  for (const old of await Other.find({ [inverse]: doc._id })) {
    if (!old.equals(other)) await changeLink(old, inverse, null, undo);
  }
  if (other) {
    for (const displaced of await Model.find({ [key]: other._id, _id: { $ne: doc._id } })) {
      await changeLink(displaced, key, null, undo);
    }
    await changeLink(other, inverse, doc._id, undo);
  }
  doc[key] = other?._id || null;
}

function saveAssignment(Model, id, data) {
  return workflow('assignment', async undo => {
    const { Other, key, fields } = relationship(Model);
    const doc = id ? await Model.findById(id) : new Model();
    if (!doc || doc.archivedAt) fail(Model.modelName + ' not found', 404);
    const { [key]: destination, ...changes } = data;
    doc.set(changes);
    if (destination && doc.isActive === false && changes.isActive === undefined) fail('Activate the teacher first');
    if (destination !== undefined || doc.isActive === false) {
      let other = null;
      if (destination && doc.isActive !== false) {
        other = await Other.findById(destination);
        if (!other || other.archivedAt || other.isActive === false) fail('Active ' + Other.modelName + ' not found', 404);
      }
      await doc.validate();
      await sync(doc, other, undo);
    }
    await doc.save();
    return id ? doc.populate(key, fields) : doc;
  });
}

function removeAssignment(Model, id, actor) {
  return workflow('assignment', async undo => {
    const doc = await Model.findById(id);
    if (!doc || doc.archivedAt) fail(Model.modelName + ' not found', 404);
    await sync(doc, null, undo);
    if (Model === Class) {
      doc.set({ isActive: false, archivedAt: new Date(), archivedBy: actor });
      await doc.save();
    } else {
      await doc.deleteOne();
    }
  });
}

module.exports = { saveAssignment, removeAssignment };
