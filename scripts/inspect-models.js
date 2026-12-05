// Spike: load both models once and print what we need to wire them up.
const fs = require("fs");
const path = require("path");
const ort = require("onnxruntime-node");

const ROOT = path.join(__dirname, "..", "ai-models");

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const rss = () => mb(process.memoryUsage().rss);

const listFiles = (dir) => {
  console.log(`\nFiles in ${dir}`);
  for (const file of fs.readdirSync(dir)) {
    const stat = fs.statSync(path.join(dir, file));
    if (stat.isFile()) console.log(`  ${file}  (${mb(stat.size)})`);
  }
};

const pickOnnx = (dir, preferred) => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".onnx"));
  const name = preferred.find((p) => files.includes(p)) || files[0];
  if (!name) throw new Error(`No .onnx file found in ${dir}`);
  return path.join(dir, name);
};

const load = async (file) => {
  const start = Date.now();
  const session = await ort.InferenceSession.create(file, {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
  });
  console.log(
    `\n${path.basename(file)}: loaded in ${Date.now() - start} ms (process RSS now ${rss()})`,
  );
  console.log("  inputs :", session.inputNames);
  console.log("  outputs:", session.outputNames);
  if (session.inputMetadata) {
    console.log("  input metadata :", JSON.stringify(session.inputMetadata));
  }
  if (session.outputMetadata) {
    console.log("  output metadata:", JSON.stringify(session.outputMetadata));
  }
  return session;
};

const SAMPLES = [
  "Thanks for sharing, this was a really helpful post.",
  "You are an idiot and nobody wants to read your garbage.",
  "I know where you live and I will hurt you.",
  "तुम बेवकूफ हो और तुम्हारा लेख बकवास है", // Hindi: "you are stupid and your article is rubbish"
  "tum bilkul pagal ho, bakwas likhte ho", // Hinglish
];

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

const testText = async () => {
  const dir = path.join(ROOT, "toxic");
  listFiles(dir);

  const config = JSON.parse(
    fs.readFileSync(path.join(dir, "config.json"), "utf8"),
  );
  const labels = Object.keys(config.id2label)
    .sort((a, b) => Number(a) - Number(b))
    .map((id) => config.id2label[id]);
  console.log("\nText model labels (config.json id2label):", labels);

  const session = await load(
    pickOnnx(dir, ["model_int8.onnx", "model_quantized.onnx", "model.onnx"]),
  );

  const { AutoTokenizer, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.localModelPath = ROOT.replace(/\\/g, "/") + "/";
  const tokenizer = await AutoTokenizer.from_pretrained("toxic");

  for (const text of SAMPLES) {
    const enc = await tokenizer(text, { truncation: true, max_length: 512 });

    const feeds = {};
    for (const name of session.inputNames) {
      if (!enc[name]) {
        throw new Error(
          `Model expects "${name}" but the tokenizer didn't produce it`,
        );
      }
      feeds[name] = new ort.Tensor("int64", enc[name].data, enc[name].dims);
    }

    const start = Date.now();
    const out = await session.run(feeds);
    const ms = Date.now() - start;

    const logits = Array.from(out[session.outputNames[0]].data);
    const scores = logits
      .map((l, i) => `${labels[i]}=${sigmoid(l).toFixed(2)}`)
      .join("  ");
    console.log(`\n"${text}"\n  ${ms} ms  ${scores}`);
  }
};

const inspectMedia = async () => {
  const dir = path.join(ROOT, "mobileclip");
  listFiles(dir);

  const all = fs.readdirSync(dir).filter((f) => f.endsWith(".onnx"));
  const int8 = all.filter((f) => f.includes("int8"));
  for (const file of int8.length ? int8 : all) {
    await load(path.join(dir, file));
  }

  for (const name of [
    "preprocessor_config.json",
    "tokenizer_config.json",
    "LICENSE",
  ]) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) {
      console.log(`\n--- ${name} ---\n${fs.readFileSync(full, "utf8")}`);
    }
  }
};

(async () => {
  console.log(`Node ${process.version}, RSS at start ${rss()}`);
  await testText();
  await inspectMedia();
  console.log(`\nDone. Final RSS ${rss()}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
