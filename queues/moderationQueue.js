const { Queue } = require("bullmq");
const connection = require("../config/redis");

const MODERATION_QUEUE = "moderation";
const MODERATION_JOB = "moderate-post";

const moderationQueue = new Queue(MODERATION_QUEUE, {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 5000 }, // retries after 5s, 10s, 20s, 40s
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
  },
});

// One job per post version. BullMQ ignores a second job with the same id,
// and custom ids cannot contain ":".
const jobIdFor = (postId, version) => `${postId}-v${version}`;

module.exports = {
  moderationQueue,
  MODERATION_QUEUE,
  MODERATION_JOB,
  jobIdFor,
};
