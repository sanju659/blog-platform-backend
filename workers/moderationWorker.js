require("dotenv").config();
const { Worker, DelayedError } = require("bullmq");
const mongoose = require("mongoose");
const connection = require("../config/redis");
const Post = require("../models/Post");
const { MODERATION_QUEUE } = require("../queues/moderationQueue");
const {
  applyDecision,
  ensureQueued,
} = require("../services/moderationService");
const { moderatePost } = require("../services/moderationScorer");
const { warmUp } = require("../services/imageModerator");
const { warmUp: warmUpImages } = require("../services/imageModerator");
const { warmUp: warmUpText } = require("../services/textModerator");
const { withHeavyLock } = require("../utils/heavyLock");

const MEDIA_POLL_MS = 5000;
const MEDIA_WAIT_LIMIT_MS =
  Number(process.env.MODERATION_MEDIA_WAIT_MS) || 15 * 60 * 1000;
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 1000;
const SWEEP_BATCH = 200;

const withTimeout = (promise, ms, label) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const processor = async (job, token) => {
  const { postId, version } = job.data;

  const post = await Post.findById(postId).select(
    "title content excerpt media published isDeleted contentVersion moderationStatus",
  );

  // Anything that makes this job pointless is skipped, not failed
  if (!post) return { skipped: "post gone" };
  if (post.contentVersion !== version) return { skipped: "outdated version" };
  if (post.moderationStatus !== "pending") {
    return { skipped: `already ${post.moderationStatus}` };
  }
  if (!post.published || post.isDeleted) return { skipped: "not public" };

  // Never decide while a video is still being compressed: check again shortly
  if (post.media.some((m) => m.status === "processing")) {
    if (Date.now() - job.timestamp > MEDIA_WAIT_LIMIT_MS) {
      await applyDecision(postId, version, "needs_review", {
        by: "system",
        reason: "media timeout",
      });
      return { decided: "needs_review", reason: "media timeout" };
    }

    await job.moveToDelayed(Date.now() + MEDIA_POLL_MS, token);
    throw new DelayedError(); // tells BullMQ this is not a failure
  }

  const result = await withHeavyLock("moderation", () =>
    withTimeout(
      moderatePost(post, { attempt: job.attemptsMade + 1 }),
      JOB_TIMEOUT_MS,
      "Moderation",
    ),
  );

  const applied = await applyDecision(postId, version, result.status, {
    by: "ai",
    reason: result.reason,
    scores: result.scores,
  });

  return { status: result.status, applied };
};

const worker = new Worker(MODERATION_QUEUE, processor, {
  connection,
  concurrency: 1,
  lockDuration: 60 * 1000,
  autorun: false, // start only after the models are loaded
});

worker.on("completed", (job, result) => {
  console.log(`Moderation job ${job.id} done:`, JSON.stringify(result));
});

worker.on("failed", async (job, err) => {
  console.error(`Moderation job ${job?.id} failed:`, err.message);
  if (!job) return; // the sweeper will pick the post up

  const maxAttempts = job.opts.attempts ?? 1;
  if (job.attemptsMade < maxAttempts) return; // BullMQ will retry it

  // Final failure: fail SAFE. Never auto-approve because the checker broke.
  try {
    await applyDecision(job.data.postId, job.data.version, "needs_review", {
      by: "system",
      reason: "moderation error",
    });
    console.error(
      `Post ${job.data.postId} sent to review after repeated errors`,
    );
  } catch (e) {
    console.error("Could not record the failed moderation:", e.message);
  }
});

worker.on("error", (err) => {
  console.error("Moderation worker error:", err.message);
});

// Finds published posts that are still pending but have no live job, and re-queues them
let sweeping = false;
const sweep = async () => {
  if (sweeping) return;
  sweeping = true;

  try {
    const posts = await Post.find({
      published: true,
      isDeleted: false,
      moderationStatus: "pending",
    })
      .select("_id contentVersion")
      .sort({ updatedAt: 1 })
      .limit(SWEEP_BATCH)
      .lean();

    let recovered = 0;
    for (const p of posts) {
      if ((await ensureQueued(p._id, p.contentVersion)) === "queued") {
        recovered++;
      }
    }

    if (recovered > 0) {
      console.log(
        `Sweeper re-queued ${recovered} post(s) that had no live job`,
      );
    }
  } catch (err) {
    console.error("Sweeper failed:", err.message);
  } finally {
    sweeping = false;
  }
};

let sweepTimer = null;

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("Moderation worker connected to MongoDB");
    sweep(); // recover anything left over while the worker was down
    sweepTimer = setInterval(sweep, SWEEP_EVERY_MS);
  })
  .catch((err) => {
    console.error(
      "Moderation worker failed to connect to MongoDB:",
      err.message,
    );
    process.exit(1);
  });

// Let the running job finish before exiting (Ctrl+C or a deploy)
const shutdown = async (signal) => {
  console.log(`${signal} received, shutting down...`);
  clearInterval(sweepTimer);
  try {
    await worker.close();
    await mongoose.disconnect();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

console.log("Loading moderation models...");
Promise.all([warmUpImages(), warmUpText()])
  .then(() => {
    console.log("Moderation models loaded");
    worker.run().catch((err) => {
      console.error("Moderation worker stopped:", err.message);
      process.exit(1);
    });
    console.log("Moderation worker started, waiting for jobs...");
  })
  .catch((err) => {
    console.error("Could not load the moderation models:", err.message);
    console.error("Check the ai-models folder, or set MODERATION_SCORER=stub");
    process.exit(1);
  });
