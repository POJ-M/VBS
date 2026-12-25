# Attendance integrity

Run `node --test test/attendance.test.js` from the backend after installing dependencies. Use Node 18+ and a disposable local MongoDB. The suite connects only to 127.0.0.1 on TEST_MONGO_PORT (default 27017), creates a random test database and drops that database during cleanup. It exercises one event in chronological order. Run the whole file together.

## Rollout

- Back up the database and verify restore on staging. Deploy API and UI together. No backfill, record deletion or changes to existing student IDs are required.
- Check that the unique partial index on StudentAttendance for vbsYear, date and records.student with rosterChecked equal to true is ready before accepting writes. If automatic index creation is disabled, have the database administrator create that index from the schema first. Do not run syncIndexes or remove existing indexes.
- Compare an individual report, both class reports and the annual grid for a known transfer. Previously saved rolls take precedence. New moves take effect on the current Indian calendar date. A saved mark remains in its original class for that day.
- Existing rolls are left intact, including any conflicting legacy marks. Review those separately. Where there is no roll and no transfer history, the first known assignment is a fallback for dates since registration, not evidence of attendance.
- Archiving a student clears the assignment. Restore the registration, then assign a class. Archive a class only after moving all assigned students. Individual changes to a student and its history are atomic. After a bulk conflict, refresh and review which rows changed before retrying.
- If rolling back, pause writes first. Older application versions ignore enrollment history and may show archived registrations or permanently delete them. Preserve the new fields and index.
