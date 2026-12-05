const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const ort = require("onnxruntime-node");

const ROOT = path.resolve(__dirname, "..");

const MODEL_PATH = path.join(
  ROOT,
  "ai-models",
  "image-safety-classifier-s",
  "image-safety-classifier-s.onnx",
);

const CLASS_NAMES = ["NSFL", "NSFW", "SFW"];

const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".bmp"];

function getImages(target) {
  if (!fs.existsSync(target)) {
    throw new Error(`Path does not exist: ${target}`);
  }

  const stat = fs.statSync(target);

  if (stat.isFile()) {
    return [target];
  }

  return fs.readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(target, entry.name);

    if (entry.isDirectory()) {
      return getImages(fullPath);
    }

    if (
      entry.isFile() &&
      IMAGE_EXTENSIONS.includes(path.extname(entry.name).toLowerCase())
    ) {
      return [fullPath];
    }

    return [];
  });
}

function softmax(values) {
  const max = Math.max(...values);
  const exps = values.map((x) => Math.exp(x - max));
  const total = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / total);
}

async function preprocessImage(imagePath) {
  const { data, info } = await sharp(imagePath)
    .rotate()
    .flatten({ background: "#ffffff" }) // transparent PNG/WebP -> white, not black
    .resize(224, 224, { fit: "fill" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.channels !== 3) {
    throw new Error(`Expected 3 RGB channels, received ${info.channels}`);
  }

  // Convert HWC RGB pixels into CHW float32 tensor.
  // Pixel values must remain in the 0-255 range.
  const pixels = new Float32Array(3 * 224 * 224);

  for (let i = 0; i < 224 * 224; i++) {
    pixels[i] = data[i * 3];
    pixels[224 * 224 + i] = data[i * 3 + 1];
    pixels[2 * 224 * 224 + i] = data[i * 3 + 2];
  }

  return new ort.Tensor("float32", pixels, [1, 3, 224, 224]);
}

async function main() {
  if (!fs.existsSync(MODEL_PATH)) {
    throw new Error(`Model not found: ${MODEL_PATH}`);
  }

  const target = process.argv[2];

  if (!target) {
    console.log(
      "Usage: node scripts/test-image-moderation3.js <image-folder-or-file>",
    );
    process.exit(1);
  }

  const targetPath = path.resolve(target);
  const images = getImages(targetPath);

  if (images.length === 0) {
    console.log("No supported images found.");
    return;
  }

  console.log(`Loading model: ${MODEL_PATH}`);

  const session = await ort.InferenceSession.create(MODEL_PATH, {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
  });

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  console.log(`Input: ${inputName}`);
  console.log(`Output: ${outputName}`);
  console.log(`\nScoring ${images.length} image(s).\n`);

  for (const imagePath of images) {
    const start = performance.now();

    try {
      const tensor = await preprocessImage(imagePath);

      const results = await session.run({
        [inputName]: tensor,
      });

      // The model may output probabilities or raw logits. Only trust the
      // values as probabilities if they are all in 0-1 and add up to ~1.
      const values = Array.from(results[outputName].data);
      const sum = values.reduce((a, b) => a + b, 0);
      const isProbabilities =
        Math.abs(sum - 1) < 0.01 && values.every((v) => v >= 0 && v <= 1);
      const probabilities = isProbabilities ? values : softmax(values);

      const scores = CLASS_NAMES.map((name, index) => ({
        name,
        score: Number(probabilities[index]),
      })).sort((a, b) => b.score - a.score);

      const elapsed = (performance.now() - start).toFixed(0);

      console.log(`${imagePath} (${elapsed} ms)`);
      console.log(
        `  raw output sum = ${sum.toFixed(3)} (${isProbabilities ? "probabilities" : "logits -> softmax applied"})`,
      );

      for (const item of scores) {
        console.log(
          `  ${item.name.padEnd(5)} = ${(item.score * 100).toFixed(2)}%`,
        );
      }

      console.log(`\n  Prediction: ${scores[0].name}`);
      console.log();
    } catch (error) {
      console.error(`Failed: ${imagePath}`);
      console.error(`  ${error.message}\n`);
    }
  }

  console.log(
    `RSS: ${(process.memoryUsage().rss / (1024 * 1024)).toFixed(0)} MB`,
  );

  await session.release();
}

main().catch((error) => {
  console.error("Test failed:", error);
  process.exit(1);
});
