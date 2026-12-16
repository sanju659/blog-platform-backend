const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const ffmpegPath = require("ffmpeg-static");
const config = require("../config/moderation");
const { scoreImage, SEVERITY } = require("./imageModerator");
const { downloadToFile, keyFromUrl } = require("../utils/storage");

const LABELS = ["sexual", "graphic", "violence"];
const FRAME_MAX_PX = 768; // the image models resize to 224 anyway

const round = (n) => Math.round(n * 10000) / 10000;
const fmt = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

// Runs ffmpeg with no shell. With onStderrLine the output is streamed line by line
// (and not kept); without it, the first 60 KB of stderr is returned.
const run = (args, { timeoutMs, onStderrLine } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-nostdin", "-hide_banner", ...args], {
      windowsHide: true,
    });

    let stderr = "";
    let pending = "";

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`ffmpeg timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    child.stderr.on("data", (data) => {
      const text = data.toString();
      if (onStderrLine) {
        pending += text;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();
        lines.forEach(onStderrLine);
      } else if (stderr.length < 60000) {
        stderr += text;
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });

// ffmpeg-static ships without ffprobe, so read the duration from ffmpeg's own report
const probe = async (file) => {
  const { stderr } = await run(["-i", file], { timeoutMs: 30000 });

  if (!/Video:/.test(stderr)) throw new Error("The file has no video stream");

  const match = stderr.match(/Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) throw new Error("Could not read the video duration");

  const duration =
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  if (!(duration > 0)) throw new Error("The video has no duration");
  return duration;
};

// Timestamps of scene changes. Only keyframes are decoded, which is far cheaper than
// decoding every frame (x264 puts a keyframe at a hard cut). Best effort: on any
// problem we simply continue with the evenly spaced frames.
const findSceneChanges = async (file) => {
  const times = [];
  try {
    await run(
      [
        "-skip_frame",
        "nokey",
        "-i",
        file,
        "-an",
        "-vf",
        `select='gt(scene,${config.video.sceneThreshold})',showinfo`,
        "-f",
        "null",
        "-",
      ],
      {
        timeoutMs: config.video.sceneScanTimeoutMs,
        onStderrLine: (line) => {
          const match = line.match(/pts_time:([\d.]+)/);
          if (match && times.length < 500) times.push(Number(match[1]));
        },
      },
    );
  } catch (err) {
    console.error("Scene scan skipped:", err.message);
  }
  return times;
};

// Scene points that don't sit on top of a point we already have, thinned out evenly
const pickScenePoints = (candidates, existing, duration) => {
  const { maxSceneFrames, minGapSeconds } = config.video;
  const chosen = [];

  for (const t of [...candidates].sort((a, b) => a - b)) {
    if (t < 0 || t > duration - 0.1) continue;
    const tooClose = [...existing, ...chosen].some(
      (other) => Math.abs(other - t) < minGapSeconds,
    );
    if (!tooClose) chosen.push(t);
  }

  if (chosen.length <= maxSceneFrames) return chosen;
  return Array.from(
    { length: maxSceneFrames },
    (_, i) => chosen[Math.floor((i * chosen.length) / maxSceneFrames)],
  );
};

// Writes one JPEG frame. Returns false if nothing could be read at that time.
const extractFrame = async (file, seconds, outPath) => {
  try {
    await run(
      [
        "-threads",
        "1",
        "-ss",
        seconds.toFixed(3),
        "-i",
        file,
        "-frames:v",
        "1",
        "-an",
        "-vf",
        `scale='min(${FRAME_MAX_PX},iw)':'min(${FRAME_MAX_PX},ih)':force_original_aspect_ratio=decrease`,
        "-q:v",
        "3",
        "-y",
        outPath,
      ],
      { timeoutMs: config.video.frameTimeoutMs },
    );
    return (await fs.stat(outPath)).size > 0;
  } catch (err) {
    console.error(`Frame at ${seconds.toFixed(1)}s failed:`, err.message);
    return false;
  }
};

// The core: works on a local file, so the test script can call it directly.
// Frames are handled one at a time (extract, score, delete): ffmpeg and the models
// never run at the same moment, and nothing piles up on disk.
const analyzeVideoFile = async (file, { onFrame } = {}) => {
  const cfg = config.video;
  const duration = await probe(file);

  const frameCount = Math.min(
    cfg.maxFrames,
    Math.max(cfg.minFrames, Math.ceil(duration / cfg.secondsPerFrame)),
  );
  const evenTimes = Array.from(
    { length: frameCount },
    (_, i) => ((i + 0.5) / frameCount) * duration,
  );
  const sceneTimes = pickScenePoints(
    await findSceneChanges(file),
    evenTimes,
    duration,
  );

  const plan = [
    ...evenTimes.map((t) => ({ t, kind: "even" })),
    ...sceneTimes.map((t) => ({ t, kind: "scene" })),
  ];

  const labels = Object.fromEntries(
    LABELS.map((l) => [l, { max: 0, at: null, hits: 0 }]),
  );
  let checked = 0;
  let sceneChecked = 0;
  let skipped = 0;
  let topPrompt = null;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mod-frames-"));
  try {
    for (const [i, point] of plan.entries()) {
      const out = path.join(dir, `frame-${i}.jpg`);
      const time = Math.min(point.t, Math.max(duration - 0.1, 0));

      if (!(await extractFrame(file, time, out))) {
        skipped++;
        continue;
      }

      const buffer = await fs.readFile(out);
      await fs.rm(out, { force: true });

      const scores = await scoreImage(buffer);
      checked++;
      if (point.kind === "scene") sceneChecked++;

      for (const label of LABELS) {
        const value = scores[label];
        if (value > labels[label].max) {
          labels[label].max = value;
          labels[label].at = time;
          if (label === "violence") topPrompt = scores.topPrompt;
        }
        const reject = config.image[label].reject;
        if (reject != null && value >= reject) labels[label].hits++;
      }

      onFrame?.({ t: time, kind: point.kind, ...scores });

      // Confirmed by enough frames: no need to look at the rest
      if (LABELS.some((l) => labels[l].hits >= cfg.minRejectFrames)) break;
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  if (checked === 0) throw new Error("Could not read any frame from the video");

  return {
    duration,
    labels,
    checked,
    sceneChecked,
    skipped,
    planned: plan.length,
    topPrompt,
  };
};

// Applies the image thresholds to the whole video. The worst frame counts, but
// auto-reject needs `minRejectFrames` frames over the line.
const decideVideo = ({ labels, duration }) => {
  let status = "approved";
  const reasons = [];
  const raise = (next) => {
    if (SEVERITY[next] > SEVERITY[status]) status = next;
  };

  for (const label of LABELS) {
    const t = config.image[label];
    const { max, at, hits } = labels[label];

    let level = "approved";
    if (t.reject != null && hits >= config.video.minRejectFrames) {
      level = "rejected";
    } else if (
      (t.reject != null && max >= t.reject) ||
      (t.review != null && max >= t.review)
    ) {
      level = "needs_review";
    }
    if (level === "approved") continue;

    const frames = hits > 1 ? ` (${hits} frames over the line)` : "";
    reasons.push(`${label} ${max.toFixed(2)} at ${fmt(at ?? 0)}${frames}`);
    raise(level);
  }

  if (duration > config.video.maxAutoCheckSeconds) {
    reasons.push(
      `longer than ${Math.round(config.video.maxAutoCheckSeconds / 60)} minutes`,
    );
    raise("needs_review");
  }

  return { status, reasons };
};

// Pipeline entry: downloads the stored video, analyses it, cleans up
const moderateVideo = async (item, index) => {
  const key = item.key || keyFromUrl(item.url);
  if (!key) throw new Error("Video has no stored file");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mod-video-"));
  try {
    const file = path.join(dir, "video.mp4");
    await downloadToFile(key, file);

    const analysis = await analyzeVideoFile(file);
    const decision = decideVideo(analysis);

    return {
      status: decision.status,
      reasons: decision.reasons.map((r) => `video ${index + 1}: ${r}`),
      record: {
        mediaId: String(item._id),
        index,
        durationSec: round(analysis.duration),
        framesChecked: analysis.checked,
        sceneFramesChecked: analysis.sceneChecked,
        framesSkipped: analysis.skipped,
        labels: Object.fromEntries(
          LABELS.map((l) => [
            l,
            {
              max: round(analysis.labels[l].max),
              at:
                analysis.labels[l].at == null
                  ? null
                  : round(analysis.labels[l].at),
              hits: analysis.labels[l].hits,
            },
          ]),
        ),
        topPrompt: analysis.topPrompt,
        status: decision.status,
      },
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
};

module.exports = { moderateVideo, analyzeVideoFile, decideVideo };
