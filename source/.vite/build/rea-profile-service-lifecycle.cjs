"use strict";

// Profile removal retires local handles before the profile identity disappears.
// Chromium-owned files are removed on the next startup after native teardown.
const entries = new Set();
function registerProfileCleanup(session, cleanup) {
  const profiles = require("./rea-browser-profiles.cjs"), id = profiles.profileIdForSession(session);
  if (!id || typeof cleanup !== "function") throw Error("Browser profile cleanup owner is invalid");
  const entry = { id, cleanup }; entries.add(entry);
  let done = false;
  return () => { if (done) return; done = true; entries.delete(entry); };
}
async function releaseProfileServices(profileId) {
  const selected = [...entries].filter(entry => entry.id === profileId), errors = [];
  for (const entry of selected) {
    try { await entry.cleanup(); entries.delete(entry); }
    catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Browser profile services could not be retired");
  return { released: selected.length };
}
module.exports = { registerProfileCleanup, releaseProfileServices };
