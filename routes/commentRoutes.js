const express = require("express");
const protect = require("../middlewares/auth_middle_ware");
const blockAdmin = require("../middlewares/blockAdmin");
const { commentEditLimiter } = require("../middlewares/rateLimiter");
const {
  validateEditComment,
  validateCommentId,
} = require("../validators/commentValidator");
const {
  editComment,
  deleteComment,
  getReplies,
} = require("../controllers/commentController");
const optionalAuth = require("../middlewares/optional_auth");

const router = express.Router();

router.patch(
  "/:commentId",
  protect,
  blockAdmin,
  commentEditLimiter,
  validateEditComment,
  editComment,
);

router.delete(
  "/:commentId",
  protect,
  blockAdmin,
  commentEditLimiter,
  validateCommentId,
  deleteComment,
);

// Public: replies under a top-level comment
router.get("/:commentId/replies", optionalAuth, validateCommentId, getReplies);

module.exports = router;
