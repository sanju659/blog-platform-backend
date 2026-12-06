const Post = require("../models/Post");
const { copyToPublic, deleteByKey } = require("../utils/storage");
const {
  moderationQueue,
  MODERATION_JOB,
  jobIdFor,
} = require("../queues/moderationQueue");

const CONTENT_TYPES = { image: "image/webp", video: "video/mp4" };

const decisionFields = (status, by, reason, scores) => ({
  moderationStatus: status,
  moderatedAt: new Date(),
  moderatedBy: by,
  moderationReason: reason,
  moderationScores: scores ?? null,
});

// Approval = make the post's private media public, then flip the status.
// The status flip and the media switch happen in ONE atomic update, so a post is
// never "approved" while its media is still private. The update only matches while
// the post still has the content version that was checked.
const approveWithMedia = async (postId, version, by, reason, scores) => {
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

  const $set = decisionFields("approved", by, reason, scores);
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
  { by = "system", reason = null, scores = null } = {},
) => {
  if (status === "approved") {
    return approveWithMedia(postId, version, by, reason, scores);
  }

  const result = await Post.updateOne(
    { _id: postId, contentVersion: version, moderationStatus: "pending" },
    { $set: decisionFields(status, by, reason, scores) },
    { timestamps: false },
  );
  return result.modifiedCount === 1;
};

// ---- Queueing ----
const LIVE_STATES = new Set([
  "waiting",
  "active",
  "delayed",
  "prioritized",
  "waiting-children",
]);

// Makes sure exactly one live job exists for this post version.
// Returns "alive" (already queued), "queued" (added now) or "error".
// Never throws: the caller's request has usually been answered already.
const ensureQueued = async (postId, version) => {
  try {
    const jobId = jobIdFor(postId, version);
    const existing = await moderationQueue.getJob(jobId);

    if (existing) {
      const state = await existing.getState();
      if (LIVE_STATES.has(state)) return "alive";
      // A finished/failed job with this id would block a new one: clear it first
      await existing.remove().catch(() => {});
    }

    await moderationQueue.add(
      MODERATION_JOB,
      { postId: String(postId), version },
      { jobId },
    );
    return "queued";
  } catch (err) {
    console.error("Could not queue moderation:", err.message);
    return "error";
  }
};

// Called by the post controllers when a published post needs checking.
const submitForModeration = (post) =>
  ensureQueued(post._id, post.contentVersion);

module.exports = { submitForModeration, ensureQueued, applyDecision };
