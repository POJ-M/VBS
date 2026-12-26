const mongoose = require('mongoose');

// Bind all nested Mongoose operations (including student ID allocation) to the
// transaction. Keep response writes and external notifications outside retries.
mongoose.set('transactionAsyncLocalStorage', true);
const Gate = mongoose.model('WorkflowGate', new mongoose.Schema({
  _id: String, revision: Number,
}, { versionKey: false }));
const pending = new Map();

function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

async function run(group, work) {
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (hello.setName || hello.msg === 'isdbgrid') {
    // Concurrent decisions on different documents must still conflict (e.g.
    // two candidates for the first active year). Only fixed group names are used.
    await Gate.updateOne({ _id: group }, { $setOnInsert: { revision: 0 } }, { upsert: true });
    return mongoose.connection.transaction(async () => {
      await Gate.updateOne({ _id: group }, { $inc: { revision: 1 } });
      return work(() => {});
    });
  }

  // Single-process development with standalone MongoDB has no transactions.
  // Serialize related requests and undo completed steps on ordinary failures.
  const undo = [];
  try {
    return await work(fn => undo.push(fn));
  } catch (error) {
    for (const fn of undo.reverse()) {
      try { await fn(); } catch { console.error('Workflow recovery required', group); }
    }
    throw error;
  }
}

function workflow(group, work) {
  const prior = pending.get(group) || Promise.resolve();
  const current = prior.then(() => run(group, work));
  const done = current.catch(() => {});
  pending.set(group, done);
  return current;
}

module.exports = { workflow, fail };
