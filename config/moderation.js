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

  // Videos can't be checked until slice 7.
  //   "review" = hold posts with videos for a human (safe default)
  //   "allow"  = publish them unchecked (development only)
  videoPolicy:
    process.env.MODERATION_VIDEO_POLICY === "allow" ? "allow" : "review",
};
