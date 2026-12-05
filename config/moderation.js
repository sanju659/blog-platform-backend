// config/moderation.js
module.exports = {
  PROMPT_VERSION: 1, // bump whenever the prompts in clipViolence.js change
  image: {
    sexual: { review: 0.35, reject: 0.85 }, // Owen NSFW
    graphic: { review: 0.1, reject: 0.85 }, // Owen NSFL
    violence: { review: 0.3, reject: null }, // CLIP: can only escalate to review
  },
};
