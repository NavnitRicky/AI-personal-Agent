// Single source of truth for where local data lives.
//
// Default: backend/data/ (gitignored — chats, auth records, the
// WhatsApp session and the secret-store key never leave this
// machine). APP_DATA_DIR overrides it, which is how tests and the
// Phase 3 boot probe run against a throwaway directory without
// touching real data. Read dynamically on every call so a test that
// sets the env var before exercising the app is honoured.
const path = require('path');

function getDataDir() {
  return process.env.APP_DATA_DIR || path.join(__dirname, '..', '..', 'data');
}

// Per-account data directory: backend/data/users/<userId>/.
// The userId is always a server-generated UUID; validate anyway so a
// crafted id can never escape the data directory.
function userDataDir(userId) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(String(userId || ''))) {
    throw new Error('Invalid user id.');
  }
  return path.join(getDataDir(), 'users', String(userId));
}

module.exports = { getDataDir, userDataDir };
