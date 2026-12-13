const fs = require("fs");
const path = require("path");
const ort = require("onnxruntime-node");
const config = require("../config/moderation");

const ROOT = path.join(__dirname, "..", "ai-models");
const MODEL_DIR = path.join(ROOT, "toxic");
const MODEL_FILE = "model_quantized.onnx";

// Only the abuse labels count. The model's other 9 outputs (male, female, muslim, ...)
// measure whether a group is MENTIONED, not abuse, and are ignored.
const ABUSE_LABELS = Object.keys(config.text.labels);
const SEVERITY = { approved: 0, needs_review: 1, rejected: 2 };
const EXCERPT_CHARS = 200;

const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const round = (n) => Math.round(n * 10000) / 10000;

let statePromise = null;

const load = () => {
  if (!statePromise) {
    statePromise = (async () => {
      // transformers.js is ESM-only, so load it with dynamic import from CommonJS
      const tf = await import("@huggingface/transformers");
      tf.env.allowRemoteModels = false; // never hit the network at runtime
      tf.env.allowLocalModels = true;
      tf.env.localModelPath = ROOT + path.sep;

      const modelConfig = JSON.parse(
        fs.readFileSync(path.join(MODEL_DIR, "config.json"), "utf8"),
      );
      const labels = Object.keys(modelConfig.id2label)
        .sort((a, b) => Number(a) - Number(b))
        .map((id) => modelConfig.id2label[id]);

      const missing = ABUSE_LABELS.filter((l) => !labels.includes(l));
      if (missing.length) {
        throw new Error(`Text model has no label(s): ${missing.join(", ")}`);
      }

      const [tokenizer, session] = await Promise.all([
        tf.AutoTokenizer.from_pretrained("toxic"),
        ort.InferenceSession.create(path.join(MODEL_DIR, MODEL_FILE), {
          intraOpNumThreads: 1,
          interOpNumThreads: 1,
        }),
      ]);

      const indexOf = Object.fromEntries(
        ABUSE_LABELS.map((l) => [l, labels.indexOf(l)]),
      );
      return { tokenizer, session, indexOf };
    })().catch((err) => {
      statePromise = null; // allow a retry on the next call
      throw err;
    });
  }
  return statePromise;
};

// Splits text into chunks of at most `maxChars`, breaking on sentence ends first
// (including the Devanagari danda), then on spaces, and only cutting a word as a last resort.
const splitIntoChunks = (text, maxChars) => {
  const clean = String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!clean) return [];

  const pieces = clean.split(/(?<=[.!?…।。])\s+|\n+/u).filter(Boolean);
  const chunks = [];
  let current = "";

  for (const piece of pieces) {
    if (piece.length > maxChars) {
      // A very long run with no sentence end: split it on spaces
      if (current) {
        chunks.push(current);
        current = "";
      }
      let part = "";
      for (const word of piece.split(" ")) {
        if (part && part.length + word.length + 1 > maxChars) {
          chunks.push(part);
          part = word;
        } else {
          part = part ? `${part} ${word}` : word;
        }
        while (part.length > maxChars) {
          chunks.push(part.slice(0, maxChars));
          part = part.slice(maxChars);
        }
      }
      if (part) chunks.push(part);
      continue;
    }

    if (current && current.length + piece.length + 1 > maxChars) {
      chunks.push(current);
      current = piece;
    } else {
      current = current ? `${current} ${piece}` : piece;
    }
  }

  if (current) chunks.push(current);
  return chunks;
};

// Share of letters written in the Latin script (1 = all Latin, 0 = none)
const latinRatio = (text) => {
  const letters = text.match(/\p{L}/gu) || [];
  if (letters.length === 0) return 1;
  const latin = text.match(/\p{Script=Latin}/gu) || [];
  return latin.length / letters.length;
};

const scoreChunk = async (state, text) => {
  const enc = await state.tokenizer(text, {
    truncation: true,
    max_length: config.text.maxTokens,
  });

  const feeds = {};
  for (const name of state.session.inputNames) {
    if (!enc[name]) throw new Error(`Text model expects "${name}"`);
    feeds[name] = new ort.Tensor("int64", enc[name].data, enc[name].dims);
  }

  const out = await state.session.run(feeds);
  const logits = out[state.session.outputNames[0]].data;

  const result = {};
  for (const label of ABUSE_LABELS) {
    result[label] = sigmoid(logits[state.indexOf[label]]);
  }
  return result;
};

const levelFor = (value, { review, reject }) => {
  if (reject != null && value >= reject) return "rejected";
  if (review != null && value >= review) return "needs_review";
  return "approved";
};

// Scores a post's text. Returns { status, reasons, scores }.
const moderateText = async ({ title, excerpt, content }) => {
  const state = await load();
  const { maxChunkChars, maxChunks, nonLatinPolicy } = config.text;

  const segments = [title, excerpt, content].flatMap((t) =>
    splitIntoChunks(t, maxChunkChars),
  );
  const truncated = segments.length > maxChunks;
  const toScore = segments.slice(0, maxChunks);

  const best = Object.fromEntries(ABUSE_LABELS.map((l) => [l, 0]));
  let worstChunk = null;
  let worstPeak = 0;
  let scored = 0;
  let skipped = 0;

  for (const chunk of toScore) {
    if (latinRatio(chunk) < 0.5) {
      skipped++; // not a language the model understands
      continue;
    }

    const s = await scoreChunk(state, chunk);
    scored++;

    for (const label of ABUSE_LABELS) {
      if (s[label] > best[label]) best[label] = s[label];
    }
    const peak = Math.max(...Object.values(s));
    if (peak > worstPeak) {
      worstPeak = peak;
      worstChunk = chunk;
    }
  }

  let status = "approved";
  const reasons = [];
  const raise = (next) => {
    if (SEVERITY[next] > SEVERITY[status]) status = next;
  };

  for (const [label, thresholds] of Object.entries(config.text.labels)) {
    const level = levelFor(best[label], thresholds);
    if (level === "approved") continue;

    const limit = level === "rejected" ? thresholds.reject : thresholds.review;
    reasons.push(`text ${label} ${best[label].toFixed(2)} >= ${limit}`);
    raise(level);
  }

  if (truncated) {
    reasons.push("text too long to check fully");
    raise("needs_review");
  }

  const unsupported = toScore.length > 0 && skipped / toScore.length > 0.5;
  if (unsupported && nonLatinPolicy === "review") {
    reasons.push("text language not supported by the automatic check");
    raise("needs_review");
  }

  return {
    status,
    reasons,
    scores: {
      checked: scored > 0,
      chunks: toScore.length,
      skippedChunks: skipped,
      unsupportedLanguage: unsupported,
      truncated,
      labels: Object.fromEntries(ABUSE_LABELS.map((l) => [l, round(best[l])])),
      excerpt:
        status !== "approved" && worstChunk
          ? worstChunk.slice(0, EXCERPT_CHARS)
          : null,
    },
  };
};

const warmUp = () => load();

module.exports = { moderateText, warmUp, splitIntoChunks };
