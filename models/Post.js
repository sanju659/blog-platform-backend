const mongoose = require("mongoose");

const postSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
    },

    // Described content
    content: {
      type: String,
      required: true,
    },

    // It is a short summary
    excerpt: {
      type: String,
      trim: true,
    },

    // Combined media (images + videos), preserves upload order
    media: {
      type: [
        {
          type: {
            type: String,
            enum: ["image", "video"],
            required: true,
          },
          url: {
            type: String,
            default: null, // null while a video is still processing
          },
          // S3 key of the stored file ("pending/..." while private, "uploads/..." once public)
          key: {
            type: String,
            default: null,
          },
          // Items created before moderation existed have no value here and count as public
          visibility: {
            type: String,
            enum: ["public", "private"],
            default: "public",
          },
          status: {
            type: String,
            enum: ["ready", "processing", "failed"],
            default: "ready",
          },
          progress: {
            type: Number,
            default: null, // 0-99 while processing, null otherwise
          },
          error: {
            type: String,
            default: null,
          },
        },
      ],
      default: [],
    },

    // Creator of the post(From User Collection)
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // What type of content!
    category: {
      type: String,
      trim: true,
      enum: [
        "Technology",
        "Nature",
        "Travel",
        "Lifestyle",
        "Programming",
        "Personal",
      ],
    },

    // It is published or Draft
    published: {
      type: Boolean,
      default: false,
    },

    // Date of publish
    publishedAt: {
      type: Date,
    },

    // Total views of the post
    views: {
      type: Number,
      default: 0,
    },

    // Soft delete flag
    isDeleted: {
      type: Boolean,
      default: false,
    },

    // Who deleted it (admin)
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // When it was deleted
    deletedAt: {
      type: Date,
      default: null,
    },

    // Reason for deletion (spam, abuse, illegal, etc.)
    deletionReason: {
      type: String,
      enum: ["spam", "abuse", "illegal", "violation", "other"],
      default: null,
    },
    // ---- Moderation ----
    // pending      = waiting for the automatic check (also the neutral state of drafts)
    // approved     = cleared. Public only if also published and not deleted.
    // needs_review = held for a human decision
    // rejected     = blocked
    moderationStatus: {
      type: String,
      enum: ["pending", "approved", "needs_review", "rejected"],
      default: "pending",
    },
    // Bumped whenever title/content/excerpt/media change. A moderation result is
    // only accepted for the version it was computed for.
    contentVersion: {
      type: Number,
      default: 1,
    },
    moderatedAt: {
      type: Date,
      default: null,
    },
    // Internal: never returned unless explicitly selected
    moderatedBy: {
      type: String, // "system" | "ai" | "admin"
      default: null,
      select: false,
    },
    moderationReason: {
      type: String,
      default: null,
      select: false,
    },
    // Internal: raw scores from the checks (admin review page and calibration)
    moderationScores: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      select: false,
    },
    // Author appeals: the content version that was appealed (one appeal per version)
    appealedVersion: {
      type: Number,
      default: null,
    },
    // Internal: the author's note to the reviewer
    appealNote: {
      type: String,
      maxlength: 500,
      default: null,
      select: false,
    },
  },
  {
    timestamps: true, // adds createdAt & updatedAt
  },
);

// Indexes
postSchema.index({ published: 1, createdAt: -1 });
postSchema.index({ author: 1 });
postSchema.index({ isDeleted: 1 });
postSchema.index({ author: 1, published: 1, isDeleted: 1, createdAt: -1 });

module.exports = mongoose.model("Post", postSchema);
