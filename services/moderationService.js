const Post = require("../models/Post");

const VALID_RESULTS = ["approved", "needs_review", "rejected"];

// Read lazily so dotenv has always run by then
const stubDelay = () => Number(process.env.MODERATION_STUB_DELAY_MS ?? 3000);
const stubResult = () =>
  VALID_RESULTS.includes(process.env.MODERATION_STUB_RESULT)
    ? process.env.MODERATION_STUB_RESULT
    : "approved";

// Applies a decision ONLY if the post still has the content version that was checked
// and is still waiting (compare-and-set). Returns true if it was applied.
const applyDecision = async (
  postId,
  version,
  status,
  { by = "system", reason = null } = {},
) => {
  const result = await Post.updateOne(
    { _id: postId, contentVersion: version, moderationStatus: "pending" },
    {
      $set: {
        moderationStatus: status,
        moderatedAt: new Date(),
        moderatedBy: by,
        moderationReason: reason,
      },
    },
    { timestamps: false },
  );
  return result.modifiedCount === 1;
};

// Slice 2 STUB: decides after a short delay, with no AI.
// Slice 3 replaces the body with a queue job. Callers won't change.
const submitForModeration = (post) => {
  const postId = post._id;
  const version = post.contentVersion;

  const timer = setTimeout(() => {
    const status = stubResult();
    applyDecision(postId, version, status, {
      reason: status === "approved" ? null : "stub",
    }).catch((err) => console.error("Moderation stub failed:", err.message));
  }, stubDelay());

  timer.unref?.();
};

module.exports = { submitForModeration, applyDecision };
