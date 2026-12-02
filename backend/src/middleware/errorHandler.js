// Central error handler — keep stack traces out of responses in production.
module.exports = (err, req, res, next) => {
  console.error('Error:', err.message);
  const status = err.status || 500;
  res.status(status).json({
    success: false,
    message: err.message || 'Something went wrong. Please try again.',
  });
};
