require("dotenv").config();
const mongoose = require("mongoose");
const Post = require("../models/Post");

const DRY_RUN = process.argv.includes("--dry-run");

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  console.log(DRY_RUN ? "DRY RUN: nothing will be written" : "LIVE RUN");

  // Posts that were already live before moderation existed stay live.
  // Drafts are left alone: they get checked when the author publishes them.
  const filter = { published: true, moderationStatus: { $exists: false } };
  const count = await Post.countDocuments(filter);
  console.log(`${count} published post(s) will be marked approved`);

  if (!DRY_RUN && count > 0) {
    const res = await Post.updateMany(
      filter,
      {
        $set: {
          moderationStatus: "approved",
          contentVersion: 1,
          moderatedAt: new Date(),
          moderatedBy: "system",
          moderationReason: "grandfathered",
        },
      },
      { timestamps: false },
    );
    console.log(`Updated ${res.modifiedCount}`);
  }

  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
