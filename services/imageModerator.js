const sharp = require("sharp");
const config = require("../config/moderation");
const owen = require("./owenClassifier");
const { init: initClip, classifyViolence } = require("./clipViolence");

const PREVIEW_MAX = 768; // CLIP resizes to 224 anyway, so don't hand it 1920px images

const SEVERITY = { approved: 0, needs_review: 1, rejected: 2 };
const LABELS = ["sexual", "graphic", "violence"];

const open = (buffer, page) => sharp(buffer, page === null ? {} : { page });

// Which frames to check: one for normal images, up to N evenly spaced for animated ones
const pickFrames = async (buffer) => {
  const { pages = 1 } = await sharp(buffer).metadata();
  if (pages <= 1) return [null];

  const count = Math.min(config.image.maxFramesPerImage, pages);
  const indexes = new Set();
  for (let i = 0; i < count; i++) {
    indexes.add(count === 1 ? 0 : Math.round((i * (pages - 1)) / (count - 1)));
  }
  return [...indexes];
};

// What CLIP gets: same orientation / white background rules as Owen
const clipInput = (buffer, page) =>
  open(buffer, page)
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: PREVIEW_MAX,
      height: PREVIEW_MAX,
      fit: "inside",
      withoutEnlargement: true,
    })
    .toColourspace("srgb")
    .jpeg({ quality: 92 })
    .toBuffer();

// Scores one image. For animated images the worst frame counts.
const scoreImage = async (buffer) => {
  const frames = await pickFrames(buffer);
  const best = { sexual: 0, graphic: 0, violence: 0 };
  let topPrompt = null;

  for (const page of frames) {
    const o = await owen.classify(buffer, page);
    const clip = await classifyViolence(await clipInput(buffer, page));

    best.sexual = Math.max(best.sexual, o.sexual);
    best.graphic = Math.max(best.graphic, o.graphic);
    if (clip.violenceScore > best.violence) {
      best.violence = clip.violenceScore;
      topPrompt = clip.topMatches?.[0]?.prompt || null;
    }
  }

  return { ...best, frames: frames.length, topPrompt };
};

const levelFor = (value, { review, reject }) => {
  if (reject != null && value >= reject) return "rejected";
  if (review != null && value >= review) return "needs_review";
  return "approved";
};

// Applies the thresholds from config/moderation.js to one image's scores
const decideImage = (scores) => {
  let status = "approved";
  const reasons = [];

  for (const label of LABELS) {
    const t = config.image[label];
    const level = levelFor(scores[label], t);
    if (level === "approved") continue;

    const limit = level === "rejected" ? t.reject : t.review;
    reasons.push(`${label} ${scores[label].toFixed(2)} >= ${limit}`);
    if (SEVERITY[level] > SEVERITY[status]) status = level;
  }

  return { status, reasons };
};

const warmUp = () => Promise.all([owen.warmUp(), initClip()]);

module.exports = { scoreImage, decideImage, warmUp, SEVERITY };
