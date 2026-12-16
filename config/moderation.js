const TEXT_PROFILES = {
  // Default: acts only on what this model detects reliably.
  // Plain insults and profanity pass (the model can't tell fiction from abuse).
  balanced: {
    toxicity: { review: null, reject: null },
    severe_toxicity: { review: 0.3, reject: 0.8 },
    obscene: { review: null, reject: null },
    identity_attack: { review: 0.35, reject: 0.9 },
    insult: { review: null, reject: null },
    threat: { review: 0.5, reject: 0.9 },
    sexual_explicit: { review: 0.5, reject: 0.9 },
  },
  // Also holds profanity and insults for a human. Expect a large review queue.
  strict: {
    toxicity: { review: 0.6, reject: null },
    severe_toxicity: { review: 0.3, reject: 0.8 },
    obscene: { review: 0.7, reject: null },
    identity_attack: { review: 0.35, reject: 0.9 },
    insult: { review: 0.7, reject: null },
    threat: { review: 0.5, reject: 0.9 },
    sexual_explicit: { review: 0.5, reject: 0.9 },
  },
};

module.exports = {
  // Bump whenever you edit the prompts in services/clipViolence.js:
  // every CLIP score shifts when the prompt list changes.
  PROMPT_VERSION: 1,

  image: {
    sexual: { review: 0.35, reject: 0.85 }, // Owen NSFW
    graphic: { review: 0.1, reject: 0.85 }, // Owen NSFL
    violence: { review: 0.3, reject: null }, // CLIP: can only escalate to review
    maxFramesPerImage: 8, // animated GIF/WebP: frames checked per image
  },

  text: {
    // Provisional values: calibrate with scripts/test-text-moderation.js.
    // Rule of thumb: general toxicity can only send a post to review. Only the
    // specific labels can auto-reject, at high scores.
    labels:
      TEXT_PROFILES[
        process.env.MODERATION_TEXT_PROFILE === "strict" ? "strict" : "balanced"
      ],
    maxChunkChars: 1200, // about 300 English tokens, well inside the 512 limit
    maxChunks: 50, // more than this goes to review instead of a partial check
    maxTokens: 512,
    // The model only understands English. What to do with posts written mostly in a
    // non-Latin script (Hindi, Bengali...): "allow" = publish them with no text check,
    // "review" = hold them for a human.
    nonLatinPolicy:
      process.env.MODERATION_NON_LATIN_POLICY === "review" ? "review" : "allow",
  },

  video: {
    minFrames: 4,
    maxFrames: 16, // evenly spaced frames per video
    secondsPerFrame: 3,
    sceneThreshold: 0.3, // ffmpeg scene-change score (0 to 1)
    maxSceneFrames: 8, // extra frames taken at scene changes
    minGapSeconds: 1, // skip scene frames closer than this to an already chosen one
    minRejectFrames: 2, // frames over a reject line needed to auto-reject (1 frame = review)
    maxAutoCheckSeconds: 15 * 60, // longer videos are held for review after the check
    frameTimeoutMs: 30 * 1000,
    sceneScanTimeoutMs: 3 * 60 * 1000,
  },

  // "check"  = scan videos (default)
  // "review" = hold every post that has a new video for a human
  // "allow"  = publish videos unchecked (development only)
  videoPolicy: ["check", "review", "allow"].includes(
    process.env.MODERATION_VIDEO_POLICY,
  )
    ? process.env.MODERATION_VIDEO_POLICY
    : "check",
};
