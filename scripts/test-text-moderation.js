require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { moderateText, warmUp } = require("../services/textModerator");

const collect = (p) => {
  if (fs.statSync(p).isDirectory()) {
    return fs.readdirSync(p).flatMap((f) => collect(path.join(p, f)));
  }
  return p.toLowerCase().endsWith(".txt") ? [p] : [];
};

const samplesFrom = (file) => {
  const raw = fs.readFileSync(file, "utf8");
  if (file.toLowerCase().endsWith(".post.txt")) return [raw]; // whole file = one post
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
};

(async () => {
  const inputs = process.argv.slice(2);
  if (inputs.length === 0) {
    console.log(
      "Usage: node scripts/test-text-moderation.js <file-or-folder> [...]",
    );
    process.exit(1);
  }

  const files = inputs.flatMap((p) => collect(path.resolve(p)));
  if (files.length === 0) {
    console.log("No .txt files found.");
    return;
  }

  console.log("Loading text model...");
  await warmUp();

  const tally = {};

  for (const file of files) {
    const name = path.basename(file);

    for (const text of samplesFrom(file)) {
      const start = Date.now();
      const result = await moderateText({
        title: "",
        excerpt: "",
        content: text,
      });
      const ms = Date.now() - start;

      const top = result.scores.checked
        ? Object.entries(result.scores.labels)
            .filter(([, v]) => v >= 0.05)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([k, v]) => `${k}=${v.toFixed(2)}`)
            .join(" ") || "-"
        : "(not checked: unsupported language)";

      const preview = text.replace(/\s+/g, " ").slice(0, 60);
      console.log(
        `${result.status.padEnd(13)} ${top.padEnd(42)} ${String(ms).padStart(5)}ms chunks=${result.scores.chunks}  ${name}: ${preview}`,
      );

      tally[name] ||= { approved: 0, needs_review: 0, rejected: 0 };
      tally[name][result.status]++;
    }
  }

  console.log("\nSummary by file:");
  console.table(tally);
  console.log(
    `RSS: ${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB`,
  );
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
