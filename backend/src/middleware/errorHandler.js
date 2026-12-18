// Central error handler (hardened in Phase 3).
//
// The full error is logged server-side; the client only ever sees:
//   - err.publicMessage, when a handler deliberately set one, or
//   - err.message for client errors (4xx) and errors marked expose
//     (deliberate, user-actionable guidance like "Supabase is not
//     configured — add X to backend/.env"), or
//   - a generic message for everything else.
// Upstream/internal messages (provider bodies, Supabase/Postgres
// errors, file paths, stack traces) never reach the client.
module.exports = (err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error('Error:', err && err.message);
  if (res.headersSent) return next(err);
  // CORS refusals and body-parser errors arrive here too.
  let status = err.status || err.statusCode || 500;
  if (err.type === 'entity.too.large') status = 413;
  if (err.type === 'entity.parse.failed') status = 400;
  let message;
  if (err.publicMessage) {
    message = err.publicMessage;
  } else if (status === 413) {
    message = 'Request body is too large.';
  } else if (status === 400 && err.type === 'entity.parse.failed') {
    message = 'Request body is not valid JSON.';
  } else if ((status >= 400 && status < 500) || err.expose) {
    message = err.message || 'Request failed.';
  } else {
    message = 'Something went wrong. Please try again.';
  }
  // Never echo a disallowed Origin back in an error body.
  if (/not allowed by CORS/i.test(err.message || '')) {
    status = 403;
    message = 'Origin not allowed.';
  }
  res.status(status).json({ success: false, message });
};
