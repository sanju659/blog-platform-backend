const { body, param, query, validationResult } = require("express-validator");

const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      message: "Validation failed",
      errors: errors.array().map((err) => ({
        field: err.path,
        message: err.msg,
      })),
    });
  }
  next();
};

const REJECT_REASONS = [
  "sexual_content",
  "graphic_violence",
  "harassment",
  "spam",
  "illegal",
  "other",
];

// No sanitizers on query values (Express 5 query objects are read-only)
const validateQueueQuery = [
  query("view").optional().isIn(["review", "appeals", "rejected"]),
  query("limit").optional().isInt({ min: 1, max: 30 }),
  query("cursor").optional().isString().isLength({ max: 60 }),
  handleValidationErrors,
];

const validateApprove = [
  param("id").isMongoId().withMessage("Invalid post ID"),
  body("version").isInt({ min: 1 }).withMessage("Version is required").toInt(),
  handleValidationErrors,
];

const validateReject = [
  param("id").isMongoId().withMessage("Invalid post ID"),
  body("version").isInt({ min: 1 }).withMessage("Version is required").toInt(),
  body("reason")
    .isIn(REJECT_REASONS)
    .withMessage(`Reason must be one of: ${REJECT_REASONS.join(", ")}`),
  body("note")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Note cannot exceed 500 characters"),
  handleValidationErrors,
];

const validateHistory = [
  param("id").isMongoId().withMessage("Invalid post ID"),
  handleValidationErrors,
];

const validateAppeal = [
  param("id").isMongoId().withMessage("Invalid post ID"),
  body("note")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage("Note cannot exceed 500 characters"),
  handleValidationErrors,
];

module.exports = {
  validateQueueQuery,
  validateApprove,
  validateReject,
  validateHistory,
  validateAppeal,
  REJECT_REASONS,
};
