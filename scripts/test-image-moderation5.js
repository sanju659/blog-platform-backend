const fs = require("fs");
const path = require("path");
const { init, classifyViolence } = require("../services/clipViolence");

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".bmp"];

function getImages(target) {
  if (!fs.existsSync(target)) {
    throw new Error(`Path does not exist: ${target}`);
  }

  if (fs.statSync(target).isFile()) return [target];

  return fs.readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(target, entry.name);
    if (entry.isDirectory()) return getImages(fullPath);
    if (
      entry.isFile() &&
      IMAGE_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())
    ) {
      return [fullPath];
    }
    return [];
  });
}

async function main() {
  const target = process.argv[2];

  if (!target) {
    console.log(
      "Usage: node scripts/test-clip-violence.js <image-folder-or-file>",
    );
    process.exit(1);
  }

  const images = getImages(path.resolve(target));

  if (images.length === 0) {
    console.log("No supported images found.");
    return;
  }

  console.log("Loading CLIP model...");
  const loadStart = performance.now();
  await init();
  const { PROMPTS } = require("../services/clipViolence"); // use the path your script really requires
  console.log(`Prompts loaded: ${PROMPTS.length}`);
  console.log(`Loaded in ${(performance.now() - loadStart).toFixed(0)} ms`);
  console.log(`\nScoring ${images.length} image(s).\n`);

  for (const imagePath of images) {
    const start = performance.now();

    try {
      const result = await classifyViolence(imagePath);
      const elapsed = (performance.now() - start).toFixed(0);

      console.log(`${imagePath} (${elapsed} ms)`);
      console.log(
        `  Violence score = ${(result.violenceScore * 100).toFixed(2)}%`,
      );

      for (const m of result.topMatches) {
        console.log(
          `  ${m.unsafe ? "[unsafe]" : "[safe]  "} ${(m.score * 100).toFixed(1).padStart(5)}%  ${m.prompt}`,
        );
      }

      console.log(`\n  Verdict: ${result.verdict}\n`);
    } catch (error) {
      console.error(`Failed: ${imagePath}`);
      console.error(`  ${error.message}\n`);
    }
  }

  console.log(
    `RSS: ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`,
  );
}

main().catch((error) => {
  console.error("Test failed:", error);
  process.exit(1);
});
