const { Schema } = require('mongoose');

// Embedded in the year-specific registration. The current class and its audit
// entry change in a single document write. Same-day changes retain write order.
module.exports = new Schema({
  fromClass: { type: Schema.Types.ObjectId, ref: 'Class', default: null },
  toClass: { type: Schema.Types.ObjectId, ref: 'Class', default: null },
  effectiveDate: { type: Date, required: true },
  reassignedAt: { type: Date, default: Date.now },
  reassignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  reason: { type: String, trim: true, maxlength: 300 },
}, { _id: false });
