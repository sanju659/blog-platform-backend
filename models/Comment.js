const mongoose = require("mongoose");

const commentSchema = new mongoose.Schema(
  {
    post: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Post",
      required: true,
    },
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    // Set only when the content is edited (slice 3). null = never edited.
    editedAt: {
      type: Date,
      default: null,
    },
    // null = top-level comment. Otherwise the top-level comment this replies under (max 2 levels).
    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Comment",
      default: null,
    },
    // Set only when replying to another reply, so the UI can show "@name"
    replyTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { timestamps: true },
);

// Top-level list for a post, newest first (also serves the cursor pagination)
commentSchema.index({ post: 1, parent: 1, createdAt: -1, _id: -1 });
// Replies under a comment, oldest first
commentSchema.index({ parent: 1, createdAt: 1, _id: 1 });
// "All comments by a user" (cleanup, moderation)
commentSchema.index({ author: 1 });

module.exports = mongoose.model("Comment", commentSchema);
