const VALID_RESULTS = ["approved", "needs_review", "rejected"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// STUB: waits a little and returns whatever .env says.
// Slice 5 replaces this with real image checks.
// `attempt` starts at 1 and counts retries (used to simulate failures in tests).
const moderatePost = async (post, { attempt = 1 } = {}) => {
  const delay = Number(process.env.MODERATION_STUB_DELAY_MS ?? 3000);
  if (delay > 0) await sleep(delay);

  const failTimes = Number(process.env.MODERATION_STUB_FAIL_TIMES || 0);
  if (attempt <= failTimes) {
    throw new Error(`stub failure on attempt ${attempt}`);
  }

  const status = VALID_RESULTS.includes(process.env.MODERATION_STUB_RESULT)
    ? process.env.MODERATION_STUB_RESULT
    : "approved";

  return {
    status,
    reason: status === "approved" ? null : "stub",
    scores: { stub: true },
  };
};

module.exports = { moderatePost };
