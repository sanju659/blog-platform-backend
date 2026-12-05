const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

const ROOT_DIR = path.resolve(__dirname, "..");

const MODEL_DIR = path.join(ROOT_DIR, "ai-models", "image-safety-classifier-s");

const REPO = "OwenElliott/image-safety-classifier-s";

const FILES = [
  "onnx/image-safety-classifier-s.onnx",
  "LICENSE",
  "LICENSE-APACHE-SwiftFormer",
];

async function downloadFile(file) {
  const filename = path.basename(file);
  const outputPath = path.join(MODEL_DIR, filename);
  const tempPath = `${outputPath}.part`;

  if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
    console.log(`Already exists: ${filename}`);
    return;
  }

  const url = `https://huggingface.co/${REPO}/resolve/main/${file}`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`Downloading ${filename} (attempt ${attempt})...`);

      const response = await fetch(url, {
        redirect: "follow",
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }

      await pipeline(
        Readable.fromWeb(response.body),
        fs.createWriteStream(tempPath),
      );

      fs.renameSync(tempPath, outputPath);

      const sizeMB = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(2);

      console.log(`Downloaded: ${filename} (${sizeMB} MB)`);
      return;
    } catch (error) {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }

      console.error(`Failed: ${error.message}`);

      if (attempt === 3) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

async function main() {
  fs.mkdirSync(MODEL_DIR, { recursive: true });

  console.log("Downloading OwenElliott Image Safety Classifier S\n");

  for (const file of FILES) {
    await downloadFile(file);
  }

  console.log("\nAll model files downloaded successfully!");
  console.log(`Location: ${MODEL_DIR}`);
}

main().catch((error) => {
  console.error("\nDownload failed:", error);
  process.exit(1);
});
