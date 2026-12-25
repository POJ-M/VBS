const { Schema, model } = require('mongoose');

// Route templates only. Never store request bodies, query strings or credentials.
const schema = new Schema({
  actor: { type: Schema.Types.ObjectId, ref: 'User' },
  target: Schema.Types.ObjectId,
  method: String,
  route: String,
  status: Number,
  occurredAt: { type: Date, default: Date.now },
}, { versionKey: false });
schema.index({ occurredAt: -1 });
module.exports = model('AuditEvent', schema);
