const config = require("../config/moderation");
const { scoreImage, decideImage, SEVERITY } = require("./imageModerator");
const { moderateText } = require("./textModerator");
const { getObjectBuffer, keyFromUrl } = require("../utils/storage");

const round = (n) => Math.round(n * 10000) / 10000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reads a media file: from S3 by key when we can, otherwise by downloading its URL
const loadMediaBuffer = async (item) => {
  const key = item.key || keyFromUrl(item.url);
  if (key) return getObjectBuffer(key);

  if (item.url) {
    const res = await fetch(item.url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`Could not download media (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  throw new Error("Media item has no stored file");
};

// Development shortcut: MODERATION_SCORER=stub skips the models entirely
const stubModerate = async (attempt) => {
  const delay = Number(process.env.MODERATION_STUB_DELAY_MS ?? 3000);
  if (delay > 0) await sleep(delay);

  const failTimes = Number(process.env.MODERATION_STUB_FAIL_TIMES || 0);
  if (attempt <= failTimes) {
    throw new Error(`stub failure on attempt ${attempt}`);
  }

  const valid = ["approved", "needs_review", "rejected"];
  const status = valid.includes(process.env.MODERATION_STUB_RESULT)
    ? process.env.MODERATION_STUB_RESULT
    : "approved";

  return {
    status,
    reason: status === "approved" ? null : "stub",
    scores: { stub: true },
  };
};

const moderatePost = async (post, { attempt = 1 } = {}) => {
  if (process.env.MODERATION_SCORER === "stub") return stubModerate(attempt);

  let status = "approved";
  const reasons = [];
  const raise = (next) => {
    if (SEVERITY[next] > SEVERITY[status]) status = next;
  };

  // Text first: it is cheap, and a clear rejection skips the image models entirely
  const text = await moderateText({
    title: post.title,
    excerpt: post.excerpt,
    content: post.content,
  });
  reasons.push(...text.reasons);
  raise(text.status);

  const images = [];
  post.media.forEach((item, index) => {
    if (item.type === "image") images.push({ item, index });
  });
  const videoCount = post.media.filter(
    (m) => m.type === "video" && m.status !== "failed",
  ).length;

  const perImage = [];

  if (status !== "rejected") {
    for (const { item, index } of images) {
      const buffer = await loadMediaBuffer(item);
      const scores = await scoreImage(buffer);
      const decision = decideImage(scores);

      perImage.push({
        mediaId: String(item._id),
        index,
        sexual: round(scores.sexual),
        graphic: round(scores.graphic),
        violence: round(scores.violence),
        frames: scores.frames,
        topPrompt: scores.topPrompt,
        status: decision.status,
      });

      decision.reasons.forEach((r) => reasons.push(`image ${index + 1}: ${r}`));
      raise(decision.status);

      if (status === "rejected") break; // no need to score the rest
    }
  }

  // Videos can't be checked yet (slice 8). Never publish them unchecked by default.
  if (
    videoCount > 0 &&
    config.videoPolicy === "review" &&
    status === "approved"
  ) {
    raise("needs_review");
    reasons.push("video not checked yet");
  }

  return {
    status,
    reason: reasons.length ? reasons.join("; ") : null,
    scores: {
      version: {
        prompts: config.PROMPT_VERSION,
        owen: "image-safety-classifier-s",
        clip: "clip-vit-base-patch32",
        text: "unbiased-toxic-roberta (quantized)",
      },
      thresholds: config.image,
      textThresholds: config.text.labels,
      text: text.scores,
      images: perImage,
      video: { count: videoCount, policy: config.videoPolicy },
    },
  };
};

module.exports = { moderatePost };
