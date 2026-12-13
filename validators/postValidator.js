const { body, param, validationResult } = require("express-validator");

// Middleware to handle validation errors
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

// Valid categories (mirrors your Post model)
const validCategories = [
  "Technology",
  "Nature",
  "Travel",
  "Lifestyle",
  "Programming",
  "Personal",
];

// Create post validation
const validateCreatePost = [
  body("title")
    .trim()
    .notEmpty()
    .withMessage("Title is required")
    .isLength({ max: 200 })
    .withMessage("Title cannot exceed 200 characters"),

  body("content")
    .notEmpty()
    .withMessage("Content is required")
    .isLength({ max: 50000 })
    .withMessage("Content cannot exceed 50,000 characters"),

  body("excerpt")
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 300 })
    .withMessage("Excerpt cannot exceed 300 characters"),

  body("category")
    .optional({ values: "falsy" })
    .isIn(validCategories)
    .withMessage(`Category must be one of: ${validCategories.join(", ")}`),

  body("published")
    .optional()
    .isBoolean()
    .withMessage("Published must be true or false")
    .toBoolean(),

  handleValidationErrors,
];

// Update post validation (all optional)
const validateUpdatePost = [
  param("id").isMongoId().withMessage("Invalid post ID"),

  body("title")
    .optional()
    .trim()
    .notEmpty()
    .withMessage("Title cannot be empty")
    .isLength({ max: 200 })
    .withMessage("Title cannot exceed 200 characters"),

  body("content")
    .optional()
    .notEmpty()
    .withMessage("Content cannot be empty")
    .isLength({ max: 50000 })
    .withMessage("Content cannot exceed 50,000 characters"),

  body("excerpt")
    .optional({ values: "falsy" })
    .trim()
    .isLength({ max: 300 })
    .withMessage("Excerpt cannot exceed 300 characters"),

  body("category")
    .optional({ values: "falsy" })
    .isIn(validCategories)
    .withMessage(`Category must be one of: ${validCategories.join(", ")}`),

  body("published")
    .optional()
    .isBoolean()
    .withMessage("Published must be true or false")
    .toBoolean(),

  handleValidationErrors,
];

// Validate MongoDB ID in params
const validatePostId = [
  param("id").isMongoId().withMessage("Invalid post ID"),

  handleValidationErrors,
];

// Set reaction validation
const validateSetReaction = [
  param("id").isMongoId().withMessage("Invalid post ID"),

  body("reaction")
    .isIn(["like", "dislike"])
    .withMessage("Reaction must be 'like' or 'dislike'"),

  handleValidationErrors,
];

module.exports = {
  validateCreatePost,
  validateUpdatePost,
  validatePostId,
  validateSetReaction,
};
