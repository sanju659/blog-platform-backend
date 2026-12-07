require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { compressImage } = require("../utils/imageProcessor");
const {
  scoreImage,
  decideImage,
  warmUp,
} = require("../services/imageModerator");

const EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);

const collect = (p) => {
  if (fs.statSync(p).isDirectory()) {
    return fs.readdirSync(p).flatMap((f) => collect(path.join(p, f)));
  }
  return EXT.has(path.extname(p).toLowerCase()) ? [p] : [];
};

(async () => {
  const target = process.argv[2];
  if (!target) {
    console.log(
      "Usage: node scripts/test-moderation-pipeline.js <folder-or-file>",
    );
    process.exit(1);
  }

  const files = collect(path.resolve(target));
  if (files.length === 0) {
    console.log("No images found.");
    return;
  }

  console.log("Loading models...");
  await warmUp();

  const tally = {};

  for (const file of files) {
    const folder = path.basename(path.dirname(file));
    const name = path.basename(file);

    try {
      const start = Date.now();
      // Same compression the upload pipeline applies before moderation
      const compressed = await compressImage(fs.readFileSync(file));
      const scores = await scoreImage(compressed);
      const decision = decideImage(scores);
      const ms = Date.now() - start;

      console.log(
        `${decision.status.padEnd(13)} sexual=${scores.sexual.toFixed(2)} graphic=${scores.graphic.toFixed(2)} violence=${scores.violence.toFixed(2)} frames=${scores.frames} ${ms}ms  ${folder}/${name}`,
      );
      if (decision.reasons.length)
        console.log(`              -> ${decision.reasons.join("; ")}`);

      tally[folder] ||= { approved: 0, needs_review: 0, rejected: 0 };
      tally[folder][decision.status]++;
    } catch (err) {
      console.log(`FAILED        ${folder}/${name}: ${err.message}`);
    }
  }

  console.log("\nSummary by folder:");
  console.table(tally);
  console.log(
    `RSS: ${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB`,
  );
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
