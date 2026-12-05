const Post = require("../models/Post");
const { copyToPublic, deleteByKey } = require("../utils/storage");

const VALID_RESULTS = ["approved", "needs_review", "rejected"];
const CONTENT_TYPES = { image: "image/webp", video: "video/mp4" };

// Read lazily so dotenv has always run by then
const stubDelay = () => Number(process.env.MODERATION_STUB_DELAY_MS ?? 3000);
const stubResult = () =>
  VALID_RESULTS.includes(process.env.MODERATION_STUB_RESULT)
    ? process.env.MODERATION_STUB_RESULT
    : "approved";

const decisionFields = (status, by, reason) => ({
  moderationStatus: status,
  moderatedAt: new Date(),
  moderatedBy: by,
  moderationReason: reason,
});

// Approval = make the post's private media public, then flip the status.
// The status flip and the media switch happen in ONE atomic update, so a post is
// never "approved" while its media is still private. The update only matches while
// the post still has the content version that was checked.
const approveWithMedia = async (postId, version, by, reason) => {
  const filter = {
    _id: postId,
    contentVersion: version,
    moderationStatus: "pending",
  };

  const post = await Post.findOne(filter).select("media");
  if (!post) return false; // edited or already decided meanwhile

  const copies = [];
  try {
    for (const item of post.media) {
      if (item.visibility === "private" && item.key) {
        const copy = await copyToPublic(
          item.key,
          CONTENT_TYPES[item.type] || "application/octet-stream",
        );
        copies.push({
          id: item._id,
          oldKey: item.key,
          key: copy.key,
          url: copy.url,
        });
      }
    }
  } catch (err) {
    await Promise.all(copies.map((c) => deleteByKey(c.key)));
    throw err;
  }

  const $set = decisionFields("approved", by, reason);
  const arrayFilters = [];
  copies.forEach((c, i) => {
    $set[`media.$[m${i}].visibility`] = "public";
    $set[`media.$[m${i}].key`] = c.key;
    $set[`media.$[m${i}].url`] = c.url;
    arrayFilters.push({ [`m${i}._id`]: c.id });
  });

  const result = await Post.updateOne(
    filter,
    { $set },
    { timestamps: false, ...(arrayFilters.length ? { arrayFilters } : {}) },
  );

  if (result.modifiedCount !== 1) {
    // Lost a race (the post was edited): remove the public copies we just made
    await Promise.all(copies.map((c) => deleteByKey(c.key)));
    return false;
  }

  // The private originals are no longer needed
  await Promise.all(copies.map((c) => deleteByKey(c.oldKey)));
  return true;
};

// Applies a decision ONLY if the post still has the content version that was checked
// and is still waiting (compare-and-set). Returns true if it was applied.
const applyDecision = async (
  postId,
  version,
  status,
  { by = "system", reason = null } = {},
) => {
  if (status === "approved") {
    return approveWithMedia(postId, version, by, reason);
  }

  const result = await Post.updateOne(
    { _id: postId, contentVersion: version, moderationStatus: "pending" },
    { $set: decisionFields(status, by, reason) },
    { timestamps: false },
  );
  return result.modifiedCount === 1;
};

// ---- Slice 3 STUB: decides after a short delay, with no AI. ----
// Slice 4 replaces everything below with a queue job. Callers won't change.
const WAIT_MS = 5000;
const MAX_WAIT_TRIES = 60; // 60 x 5 s = 5 minutes

const schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
};

const stubAttempt = async (postId, version, triesLeft) => {
  try {
    // Never decide while a video is still being compressed
    const stillProcessing = await Post.exists({
      _id: postId,
      contentVersion: version,
      moderationStatus: "pending",
      "media.status": "processing",
    });

    if (stillProcessing) {
      if (triesLeft > 0) {
        schedule(() => stubAttempt(postId, version, triesLeft - 1), WAIT_MS);
      } else {
        await applyDecision(postId, version, "needs_review", {
          reason: "media timeout",
        });
      }
      return;
    }

    const status = stubResult();
    await applyDecision(postId, version, status, {
      reason: status === "approved" ? null : "stub",
    });
  } catch (err) {
    console.error("Moderation stub failed:", err.message);
  }
};

const submitForModeration = (post) => {
  const postId = post._id;
  const version = post.contentVersion;
  schedule(() => stubAttempt(postId, version, MAX_WAIT_TRIES), stubDelay());
};

module.exports = { submitForModeration, applyDecision };
