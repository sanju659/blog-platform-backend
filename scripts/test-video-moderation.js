require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { warmUp } = require("../services/imageModerator");
const { analyzeVideoFile, decideVideo } = require("../services/videoModerator");

const EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);
const fmt = (s) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const collect = (p) => {
  if (fs.statSync(p).isDirectory()) {
    return fs.readdirSync(p).flatMap((f) => collect(path.join(p, f)));
  }
  return EXT.has(path.extname(p).toLowerCase()) ? [p] : [];
};

(async () => {
  const verbose = process.argv.includes("--verbose");
  const inputs = process.argv.slice(2).filter((a) => !a.startsWith("--"));

  if (inputs.length === 0) {
    console.log(
      "Usage: node scripts/test-video-moderation.js <file-or-folder> [--verbose]",
    );
    process.exit(1);
  }

  const files = inputs.flatMap((p) => collect(path.resolve(p)));
  if (files.length === 0) {
    console.log("No video files found.");
    return;
  }

  console.log("Loading models...");
  await warmUp();

  const tally = {};

  for (const file of files) {
    const folder = path.basename(path.dirname(file));
    const name = path.basename(file);
    const start = Date.now();

    try {
      if (verbose) console.log(`\n${folder}/${name}`);

      const analysis = await analyzeVideoFile(file, {
        onFrame: verbose
          ? (f) =>
              console.log(
                `    ${fmt(f.t).padStart(5)} ${f.kind.padEnd(5)} sexual=${f.sexual.toFixed(2)} graphic=${f.graphic.toFixed(2)} violence=${f.violence.toFixed(2)}`,
              )
          : undefined,
      });
      const decision = decideVideo(analysis);
      const secs = ((Date.now() - start) / 1000).toFixed(1);

      const l = analysis.labels;
      console.log(
        `${decision.status.padEnd(13)} ${fmt(analysis.duration)} long, ${analysis.checked} frames (${analysis.sceneChecked} scene) ` +
          `sexual=${l.sexual.max.toFixed(2)} graphic=${l.graphic.max.toFixed(2)} violence=${l.violence.max.toFixed(2)} ${secs}s  ${folder}/${name}`,
      );
      if (decision.reasons.length) {
        console.log(`              -> ${decision.reasons.join("; ")}`);
      }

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
