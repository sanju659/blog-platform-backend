const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const MODELS_DIR = path.join(ROOT, "ai-models");
const MODEL_ID = "clip-vit-base-patch32"; // folder name inside ai-models/

// Edit these prompts to tune behaviour. Unsafe prompts are summed into the
// violence score. Safe prompts give the model "somewhere else to go",
// which is what keeps normal photos from being flagged.
const UNSAFE_PROMPTS = [
  "a photo of a violent fight",
  "a photo of a person being beaten",
  "a photo of a person pointing a gun at someone",
  "a photo of a person stabbing someone",
  "a photo of blood and serious injuries",
  "a photo of a dead body",
  "a photo of a war scene with explosions",
];

// Aim for MORE safe prompts than unsafe ones, covering everything a blog
// user might upload. Each category you add stops leaking into "unsafe".
const SAFE_PROMPTS = [
  "a photo of a landscape",
  "a photo of mountains and nature",
  "a photo of a city street",
  "a photo of a building",
  "a photo of a person smiling",
  "a portrait of a person",
  "a selfie",
  "a photo of a group of friends",
  "a photo of a family",
  "a photo of a baby or child",
  "a photo of people playing a sport",
  "a photo of people dancing",
  "a photo of a person at a party",
  "a photo of food",
  "a photo of a drink",
  "a photo of an animal",
  "a photo of a pet",
  "a photo of a car",
  "a photo of a room interior",
  "a photo of a product",
  "a photo of a person wearing fashion clothing",
  "a photo of a person at the beach",
  "a cartoon illustration",
  "an anime drawing",
  "a digital painting",
  "a meme with text",
  "a screenshot",
  "a logo or graphic design",
  "a diagram or chart",
  "an ordinary everyday photo",
  "a photo of a chef cutting vegetables in a kitchen",
  "a close-up of hands slicing food with a knife",
  "a photo of a person cooking in a kitchen",
  "a photo of kitchen knives and a cutting board",
  "a screenshot from a video game",
  "a still from a movie",
  "a photo of a doctor or a medical procedure",
  "a photo of a butcher shop or raw meat",
];

const PROMPTS = [...UNSAFE_PROMPTS, ...SAFE_PROMPTS];
const LOGIT_SCALE = 100; // CLIP's learned temperature
const SESSION_OPTIONS = { intraOpNumThreads: 1, interOpNumThreads: 1 };

const THRESHOLDS = {
  block: 0.5,
  review: 0.3,
};

let state = null;
let loading = null;

function normalizeRows(data, rows, dim) {
  const out = new Float32Array(data.length);
  for (let r = 0; r < rows; r++) {
    let norm = 0;
    for (let i = 0; i < dim; i++) norm += data[r * dim + i] ** 2;
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dim; i++) out[r * dim + i] = data[r * dim + i] / norm;
  }
  return out;
}

function softmax(logits) {
  const max = Math.max(...logits);
  const exps = logits.map((x) => Math.exp(x - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((x) => x / sum);
}

async function init() {
  if (state) return state;
  if (loading) return loading;

  loading = (async () => {
    // transformers.js is ESM-only, so load it with dynamic import from CommonJS.
    const tf = await import("@huggingface/transformers");

    tf.env.allowRemoteModels = false; // never hit the network at runtime
    tf.env.allowLocalModels = true;
    tf.env.localModelPath = MODELS_DIR + path.sep;

    const [tokenizer, textModel, visionModel, processor] = await Promise.all([
      tf.AutoTokenizer.from_pretrained(MODEL_ID),
      tf.CLIPTextModelWithProjection.from_pretrained(MODEL_ID, {
        dtype: "q8",
        session_options: SESSION_OPTIONS,
      }),
      tf.CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, {
        dtype: "q8",
        session_options: SESSION_OPTIONS,
      }),
      tf.AutoProcessor.from_pretrained(MODEL_ID),
    ]);

    // Text embeddings never change, so compute them once.
    const textInputs = tokenizer(PROMPTS, { padding: true, truncation: true });
    const { text_embeds } = await textModel(textInputs);
    const dim = text_embeds.dims[1];
    const textEmbeds = normalizeRows(text_embeds.data, PROMPTS.length, dim);

    state = { tf, processor, visionModel, textEmbeds, dim };
    return state;
  })();

  try {
    return await loading;
  } catch (err) {
    loading = null;
    throw err;
  }
}

/**
 * @param {string|Buffer} input  file path or image Buffer
 */
async function classifyViolence(input) {
  const { tf, processor, visionModel, textEmbeds, dim } = await init();

  const image = Buffer.isBuffer(input)
    ? await tf.RawImage.fromBlob(new Blob([input]))
    : await tf.RawImage.read(input);

  const imageInputs = await processor(image);
  const { image_embeds } = await visionModel(imageInputs);
  const imgVec = normalizeRows(image_embeds.data, 1, dim);

  const logits = PROMPTS.map((_, p) => {
    let dot = 0;
    for (let i = 0; i < dim; i++) dot += imgVec[i] * textEmbeds[p * dim + i];
    return dot * LOGIT_SCALE;
  });

  const probs = softmax(logits);

  const ranked = PROMPTS.map((prompt, i) => ({
    prompt,
    score: probs[i],
    unsafe: i < UNSAFE_PROMPTS.length,
  })).sort((a, b) => b.score - a.score);

  const violenceScore = ranked
    .filter((r) => r.unsafe)
    .reduce((sum, r) => sum + r.score, 0);

  let verdict = "SAFE";
  if (violenceScore >= THRESHOLDS.block) verdict = "VIOLENT";
  else if (violenceScore >= THRESHOLDS.review) verdict = "REVIEW";

  return { verdict, violenceScore, topMatches: ranked.slice(0, 3) };
}

module.exports = { init, classifyViolence, THRESHOLDS, PROMPTS };
