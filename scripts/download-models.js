const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

const ROOT_DIR = path.join(__dirname, "..");
const MODELS_DIR = path.join(ROOT_DIR, "ai-models");

const FILES = [
  // ProtectAI - Unbiased Toxic RoBERTa
  {
    name: "Toxic RoBERTa",
    repo: "protectai/unbiased-toxic-roberta-onnx",
    folder: "toxic",
    files: [
      "model_quantized.onnx",
      "tokenizer.json",
      "vocab.json",
      "merges.txt",
      "config.json",
      "tokenizer_config.json",
      "special_tokens_map.json",
    ],
  },

  // MobileCLIP-S0
  {
    name: "MobileCLIP-S0",
    repo: "Ahmed107/apple_MobileCLIP-S0",
    folder: "mobileclip",
    files: [
      "onnx/vision_model_int8.onnx",
      "onnx/text_model_int8.onnx",
      "tokenizer.json",
      "preprocessor_config.json",
      "config.json",
    ],
  },
];

async function downloadFile(url, destination, fileName) {
  const tempFile = `${destination}.part`;

  // Skip already downloaded files
  if (fs.existsSync(destination)) {
    const stats = fs.statSync(destination);

    if (stats.size > 0) {
      console.log(`Already exists: ${fileName}`);
      return;
    }
  }

  // Remove incomplete download from an earlier attempt
  if (fs.existsSync(tempFile)) {
    fs.unlinkSync(tempFile);
  }

  console.log(`Downloading: ${fileName}`);

  const response = await fetch(url, {
    redirect: "follow",
  });

  if (!response.ok) {
    throw new Error(`Download failed (${response.status}): ${url}`);
  }

  if (!response.body) {
    throw new Error(`Empty response: ${url}`);
  }

  const totalSize = Number(response.headers.get("content-length")) || 0;
  let downloadedSize = 0;

  const progressStream = new (require("stream").Transform)({
    transform(chunk, encoding, callback) {
      downloadedSize += chunk.length;

      if (totalSize > 0) {
        const percentage = ((downloadedSize / totalSize) * 100).toFixed(1);

        process.stdout.write(`\r${fileName}: ${percentage}%`);
      } else {
        process.stdout.write(
          `\r${fileName}: ${(downloadedSize / 1024 / 1024).toFixed(2)} MB`,
        );
      }

      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body),
      progressStream,
      fs.createWriteStream(tempFile),
    );

    // Move completed download into its final location
    fs.renameSync(tempFile, destination);

    console.log(`\nCompleted: ${fileName}`);
  } catch (error) {
    if (fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }

    throw error;
  }
}

async function downloadWithRetry(url, destination, fileName) {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await downloadFile(url, destination, fileName);
      return;
    } catch (error) {
      console.error(`\nAttempt ${attempt}/${maxAttempts} failed.`);
      console.error(error.message);

      if (attempt === maxAttempts) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

async function downloadModels() {
  console.log("\n==================================");
  console.log("   AI MODEL DOWNLOAD STARTED");
  console.log("==================================\n");

  for (const model of FILES) {
    console.log(`\n--- ${model.name} ---`);

    const modelDir = path.join(MODELS_DIR, model.folder);

    fs.mkdirSync(modelDir, { recursive: true });

    for (const file of model.files) {
      const destinationName = path.basename(file);
      const destination = path.join(modelDir, destinationName);

      const url = `https://huggingface.co/${model.repo}/resolve/main/${file}`;

      await downloadWithRetry(url, destination, destinationName);
    }
  }

  console.log("\n==================================");
  console.log("   ALL AI MODELS READY!");
  console.log("==================================\n");
}

downloadModels().catch((error) => {
  console.error("\nAI MODEL DOWNLOAD FAILED!");
  console.error(error);
  process.exit(1);
});
