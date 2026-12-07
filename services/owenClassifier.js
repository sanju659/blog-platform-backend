const path = require("path");
const sharp = require("sharp");
const ort = require("onnxruntime-node");

const MODEL_PATH = path.join(
  __dirname,
  "..",
  "ai-models",
  "image-safety-classifier-s",
  "image-safety-classifier-s.onnx",
);
const SIZE = 224;

let sessionPromise = null;

const getSession = () => {
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(MODEL_PATH, {
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    }).catch((err) => {
      sessionPromise = null; // allow a retry on the next call
      throw err;
    });
  }
  return sessionPromise;
};

const softmax = (values) => {
  const max = Math.max(...values);
  const exps = values.map((x) => Math.exp(x - max));
  const total = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / total);
};

// `page` is null for normal images, or a frame number for animated ones.
// Preprocessing matches the test script your thresholds were calibrated with.
const classify = async (buffer, page = null) => {
  const { data, info } = await sharp(buffer, page === null ? {} : { page })
    .rotate()
    .flatten({ background: "#ffffff" }) // transparent -> white, not black
    .resize(SIZE, SIZE, { fit: "fill" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.channels !== 3) {
    throw new Error(`Expected 3 RGB channels, received ${info.channels}`);
  }

  // HWC RGB bytes -> CHW float32, values kept in 0-255 (no normalization)
  const plane = SIZE * SIZE;
  const pixels = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    pixels[i] = data[i * 3];
    pixels[plane + i] = data[i * 3 + 1];
    pixels[2 * plane + i] = data[i * 3 + 2];
  }

  const session = await getSession();
  const results = await session.run({
    [session.inputNames[0]]: new ort.Tensor("float32", pixels, [
      1,
      3,
      SIZE,
      SIZE,
    ]),
  });

  const values = Array.from(results[session.outputNames[0]].data);
  const sum = values.reduce((a, b) => a + b, 0);
  const isProbabilities =
    Math.abs(sum - 1) < 0.01 && values.every((v) => v >= 0 && v <= 1);
  const probs = isProbabilities ? values : softmax(values);

  // Class order confirmed on your test images: NSFL, NSFW, SFW
  return { graphic: probs[0], sexual: probs[1], safe: probs[2] };
};

const warmUp = () => getSession();

module.exports = { classify, warmUp };
