const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

const ROOT_DIR = path.resolve(__dirname, "..");
const MODEL_NAME = "clip-vit-base-patch32";
const MODEL_DIR = path.join(ROOT_DIR, "ai-models", MODEL_NAME);

const REPO = "Xenova/clip-vit-base-patch32";

// Quantized (q8) ONNX files keep the download and RAM usage small.
const FILES = [
  "config.json",
  "preprocessor_config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "special_tokens_map.json",
  "vocab.json",
  "merges.txt",
  "onnx/text_model_quantized.onnx",
  "onnx/vision_model_quantized.onnx",
];

async function downloadFile(file) {
  const outputPath = path.join(MODEL_DIR, file);
  const tempPath = `${outputPath}.part`;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
    console.log(`Already exists: ${file}`);
    return;
  }

  const url = `https://huggingface.co/${REPO}/resolve/main/${file}`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`Downloading ${file} (attempt ${attempt})...`);

      const response = await fetch(url, { redirect: "follow" });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status} for ${url}`);
      }

      await pipeline(
        Readable.fromWeb(response.body),
        fs.createWriteStream(tempPath),
      );

      fs.renameSync(tempPath, outputPath);

      const sizeMB = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(2);
      console.log(`Downloaded: ${file} (${sizeMB} MB)`);
      return;
    } catch (error) {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      console.error(`Failed: ${error.message}`);
      if (attempt === 3) throw error;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  console.log(`Downloading ${REPO}\n`);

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
