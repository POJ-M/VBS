# Phase 2 deployment and privacy checks

## Compatible rollout

1. Install with `npm ci` in both directories. Run `npm test` from the backend using a disposable MongoDB on 127.0.0.1 and, optionally, TEST_MONGO_PORT. Each suite uses a new random database, ignores MONGODB_URI and drops only its own database. Run `npm run build` from the frontend.
2. Verify an encrypted database backup in the hosting console and rehearse restoration into an isolated environment. Compare registration counts and a transfer report there. Never restore test data over production. This repository change does not configure the backup provider.
3. Keep distinct JWT secrets, set NODE_ENV=production, use HTTPS and configure FRONTEND_URL and any EXTRA_ORIGINS with only approved frontend origins. Allow credentialed requests and X-VBS-Session through the proxy. Serve the API at /api. Prefer a same-site deployment. Check sign-in, refresh after reload, and logout in the target browsers, especially if the API is cross-site and third-party cookies are restricted.
4. Deploy the backend first, then the web app. Refresh tokens rotate into hashed entries on use. The browser exchanges a previously stored refresh token on first load and removes legacy keys on success or unauthorized response. Existing API clients retain the JSON token contract. No bulk account migration or password reset is required.
5. Verify accounts marked for a password change can sign out or choose a new password. Check editor drafts, viewer reports, assigned teacher exports, QR printing and camera permissions on an actual device. Browser printouts retain only fields served to that role.
6. If rolling back, roll back the UI first. The previous server cannot read hashed refresh entries, so users may have to sign in again. Do not restore plaintext refresh tokens or discard attendance records.

## Visibility and monitoring

- Administrators can read the latest 100 audit events at GET /api/audit-events. Writes, report reads and teacher export requests log route templates, outcome and available actor and target IDs. This records data requests, not individual print commands. Logging runs after the response and is best effort. Monitor for audit write failures.
- Viewers retain reporting and attendance access with contact, parent, school and private note fields omitted. Editors may review their own submitted details. Teachers can access their assigned class, their own staff record and the existing current-class contact export. Annual and category reports still contain student identities and demographic information. Share them only with approved staff.
- Set an organization-approved retention period for audit data, backup copies and downloaded reports. No automatic purge is introduced. Configure upstream proxy logs to omit query strings and redact the legacy QR validation URL. The updated browser sends the QR value in a POST body.
- Use a staging browser to check real origins and cookie policy before release. The automated tests exercise application behavior and do not certify the deployment or its infrastructure.
