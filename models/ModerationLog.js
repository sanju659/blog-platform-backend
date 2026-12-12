const mongoose = require("mongoose");

// Append-only history of every moderation decision and appeal
const moderationLogSchema = new mongoose.Schema(
  {
    post: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Post",
      required: true,
    },
    version: { type: Number },
    event: { type: String, enum: ["decision", "appeal"], required: true },
    from: { type: String, default: null },
    to: { type: String, default: null },
    actorType: {
      type: String,
      enum: ["ai", "system", "admin", "author"],
      required: true,
    },
    // The admin or author who acted (null for ai/system)
    actor: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reason: { type: String, default: null },
    note: { type: String, default: null },
    // Snapshot of the AI scores and thresholds, when the decision came from the AI
    scores: { type: mongoose.Schema.Types.Mixed, default: undefined },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

moderationLogSchema.index({ post: 1, createdAt: -1 });
moderationLogSchema.index({ actor: 1, createdAt: -1 });
moderationLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model("ModerationLog", moderationLogSchema);
