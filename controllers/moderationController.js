const mongoose = require("mongoose");
const Post = require("../models/Post");
const ModerationLog = require("../models/ModerationLog");
const {
  applyDecision,
  queueFilter,
  getModerationCounts,
} = require("../services/moderationService");
const { serializePost } = require("../utils/mediaUrls");

const PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 30;
const CONTENT_PREVIEW = 600;

// ---------- Admin ----------

// GET /api/admin/moderation/stats
exports.getStats = async (req, res) => {
  try {
    res.status(200).json(await getModerationCounts());
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// GET /api/admin/moderation/queue?view=review|appeals|rejected&limit=10&cursor=...
exports.getQueue = async (req, res) => {
  try {
    const view = req.query.view || "review";
    const limit = Math.min(
      Math.max(parseInt(req.query.limit, 10) || PAGE_SIZE, 1),
      MAX_PAGE_SIZE,
    );
    // Oldest first for work queues, newest first for blocked posts
    const dir = view === "rejected" ? -1 : 1;
    const op = dir === 1 ? "$gt" : "$lt";

    const filter = queueFilter(view);

    // Cursor format: "<moderatedAtMs>_<postId>"
    if (req.query.cursor) {
      const [ms, id] = String(req.query.cursor).split("_");
      const date = new Date(Number(ms));

      if (isNaN(date.getTime()) || !/^[a-f0-9]{24}$/i.test(id || "")) {
        return res.status(400).json({ message: "Invalid cursor" });
      }

      filter.$and = [
        {
          $or: [
            { moderatedAt: { [op]: date } },
            {
              moderatedAt: date,
              _id: { [op]: new mongoose.Types.ObjectId(id) },
            },
          ],
        },
      ];
    }

    const rows = await Post.find(filter)
      .select("+moderationScores +moderationReason +moderatedBy +appealNote")
      .populate("author", "fullName username image status")
      .sort({ moderatedAt: dir, _id: dir })
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const items = await Promise.all(
      page.map(async (post) => {
        const p = await serializePost(post, req.user); // signs private media for admins
        const content = p.content || "";

        return {
          _id: p._id,
          title: p.title,
          excerpt: p.excerpt || null,
          content: content.slice(0, CONTENT_PREVIEW),
          contentTruncated: content.length > CONTENT_PREVIEW,
          category: p.category || null,
          createdAt: p.createdAt,
          publishedAt: p.publishedAt || null,
          contentVersion: p.contentVersion,
          moderationStatus: p.moderationStatus,
          moderatedAt: p.moderatedAt,
          moderatedBy: p.moderatedBy || null,
          moderationReason: p.moderationReason || null,
          scores: p.moderationScores || null,
          appealed:
            p.appealedVersion != null && p.appealedVersion === p.contentVersion,
          appealNote: p.appealNote || null,
          author: p.author,
          media: p.media,
        };
      }),
    );

    const last = page[page.length - 1];
    res.status(200).json({
      items,
      hasMore,
      nextCursor:
        hasMore && last
          ? `${new Date(last.moderatedAt || 0).getTime()}_${last._id}`
          : null,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// Shared checks for approve/reject. Sends the error response itself and returns
// null when the decision can't go ahead.
const loadForDecision = async (req, res, allowedStatuses) => {
  const version = Number(req.body.version);

  const post = await Post.findOne({
    _id: req.params.id,
    isDeleted: false,
  }).select("media contentVersion moderationStatus");

  if (!post) {
    res.status(404).json({ message: "Post not found" });
    return null;
  }
  if (post.contentVersion !== version) {
    res
      .status(409)
      .json({ message: "The author edited this post. Refresh the list." });
    return null;
  }
  if (!allowedStatuses.includes(post.moderationStatus)) {
    res
      .status(409)
      .json({ message: "This post was already decided. Refresh the list." });
    return null;
  }
  return { post, version };
};

// POST /api/admin/moderation/:id/approve  { version }
exports.approvePost = async (req, res) => {
  try {
    const expect = ["needs_review", "rejected"]; // rejected = overturning a decision
    const loaded = await loadForDecision(req, res, expect);
    if (!loaded) return;
    const { post, version } = loaded;

    // Approving now would leave a still-compressing video private forever
    if (post.media.some((m) => m.status === "processing")) {
      return res.status(409).json({
        message: "A video is still processing. Try again in a minute.",
      });
    }

    const applied = await applyDecision(post._id, version, "approved", {
      by: "admin",
      actorId: req.user._id,
      reason: "approved by admin",
      expect,
    });

    if (!applied) {
      return res
        .status(409)
        .json({ message: "This post changed meanwhile. Refresh the list." });
    }

    res.status(200).json({ moderationStatus: "approved" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// POST /api/admin/moderation/:id/reject  { version, reason, note? }
exports.rejectPost = async (req, res) => {
  try {
    const expect = ["needs_review"];
    const loaded = await loadForDecision(req, res, expect);
    if (!loaded) return;
    const { post, version } = loaded;

    const applied = await applyDecision(post._id, version, "rejected", {
      by: "admin",
      actorId: req.user._id,
      reason: req.body.reason,
      note: req.body.note || null,
      expect,
    });

    if (!applied) {
      return res
        .status(409)
        .json({ message: "This post changed meanwhile. Refresh the list." });
    }

    res.status(200).json({ moderationStatus: "rejected" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// GET /api/admin/moderation/:id/history
exports.getHistory = async (req, res) => {
  try {
    const history = await ModerationLog.find({ post: req.params.id })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate("actor", "fullName")
      .select("-scores")
      .lean();

    res.status(200).json({ history });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// ---------- Author ----------

// POST /api/posts/:id/appeal  { note? }
exports.appealPost = async (req, res) => {
  try {
    const post = await Post.findOne({
      _id: req.params.id,
      author: req.user._id,
      isDeleted: false,
    }).select("published moderationStatus contentVersion appealedVersion");

    if (!post) return res.status(404).json({ message: "Post not found" });

    if (!post.published) {
      return res
        .status(400)
        .json({ message: "Publish the post before sending an appeal" });
    }
    if (post.moderationStatus !== "rejected") {
      return res
        .status(400)
        .json({ message: "Only blocked posts can be appealed" });
    }
    if (post.appealedVersion === post.contentVersion) {
      return res
        .status(400)
        .json({ message: "You have already appealed this decision" });
    }

    const note = req.body.note || null;
    const version = post.contentVersion;

    // Compare-and-set: still rejected, same version, not appealed yet
    const result = await Post.updateOne(
      {
        _id: post._id,
        author: req.user._id,
        contentVersion: version,
        moderationStatus: "rejected",
        appealedVersion: { $ne: version },
      },
      {
        $set: {
          moderationStatus: "needs_review",
          appealedVersion: version,
          appealNote: note,
          moderatedAt: new Date(), // it enters the review queue now
        },
      },
      { timestamps: false },
    );

    if (result.modifiedCount !== 1) {
      return res
        .status(409)
        .json({ message: "This post changed. Reload the page and try again." });
    }

    await ModerationLog.create({
      post: post._id,
      version,
      event: "appeal",
      from: "rejected",
      to: "needs_review",
      actorType: "author",
      actor: req.user._id,
      note,
    }).catch((err) =>
      console.error("Could not write moderation log:", err.message),
    );

    res.status(200).json({
      message: "Appeal sent",
      moderationStatus: "needs_review",
      appealedVersion: version,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};
