const mongoose = require("mongoose");
const Post = require("../models/Post");
const Comment = require("../models/Comment");
const User = require("../models/User");
const { publicPostFilter } = require("../utils/postVisibility");

const PAGE_SIZE = 10;
const REPLY_PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 30;

// Only published, non-deleted posts can have comments
const findCommentablePost = (id) =>
  Post.findOne(publicPostFilter({ _id: id })).select("_id");

// Suspended/banned accounts: their comments are hidden everywhere.
// Excluded BEFORE paging so pages are never cut short.
const getHiddenAuthorIds = () =>
  User.distinct("_id", { status: { $ne: "active" } });

const authorLookup = [
  {
    $lookup: {
      from: "users",
      localField: "author",
      foreignField: "_id",
      as: "author",
      pipeline: [
        { $match: { status: "active" } },
        { $project: { fullName: 1, username: 1, image: 1 } },
      ],
    },
  },
  { $unwind: "$author" },
];

const replyToLookup = [
  {
    $lookup: {
      from: "users",
      localField: "replyTo",
      foreignField: "_id",
      as: "replyTo",
      pipeline: [
        { $match: { status: "active" } },
        { $project: { fullName: 1, username: 1 } },
      ],
    },
  },
  { $unwind: { path: "$replyTo", preserveNullAndEmptyArrays: true } },
];

const formatComment = (comment, viewerId) => ({
  _id: comment._id,
  content: comment.content,
  createdAt: comment.createdAt,
  editedAt: comment.editedAt || null,
  parent: comment.parent || null,
  // Only a populated object counts; a raw ObjectId means "not loaded"
  replyTo: comment.replyTo?.fullName
    ? {
        fullName: comment.replyTo.fullName,
        username: comment.replyTo.username || null,
      }
    : null,
  replyCount: comment.replyCount || 0,
  author: {
    _id: comment.author._id,
    fullName: comment.author.fullName,
    username: comment.author.username || null,
    image: comment.author.image,
  },
  // UI hint only. Ownership is always re-checked on the server for edit/delete.
  isMine: !!viewerId && comment.author._id.toString() === viewerId.toString(),
});

// The logged-in user's public fields, shaped like a populated comment author
const ownerShape = (user) => ({
  _id: user._id,
  fullName: user.fullName,
  username: user.username,
  image: user.image,
});

// Cursor format: "<createdAtMs>_<commentId>"
const parseCursor = (raw) => {
  const [ms, id] = String(raw).split("_");
  const date = new Date(Number(ms));
  if (isNaN(date.getTime()) || !/^[a-f0-9]{24}$/i.test(id || "")) return null;
  return { date, id: new mongoose.Types.ObjectId(id) };
};

const clampLimit = (value, fallback) =>
  Math.min(Math.max(parseInt(value, 10) || fallback, 1), MAX_PAGE_SIZE);

// GET /api/posts/:id/comments?limit=10&cursor=...  (public)
// Top-level comments only, newest first. Each has a replyCount.
exports.getComments = async (req, res) => {
  try {
    const post = await findCommentablePost(req.params.id);
    if (!post) return res.status(404).json({ message: "Post not found" });

    const limit = clampLimit(req.query.limit, PAGE_SIZE);

    let cursorMatch = null;
    if (req.query.cursor) {
      const c = parseCursor(req.query.cursor);
      if (!c) return res.status(400).json({ message: "Invalid cursor" });

      cursorMatch = {
        $or: [
          { createdAt: { $lt: c.date } },
          { createdAt: c.date, _id: { $lt: c.id } },
        ],
      };
    }

    const hiddenIds = await getHiddenAuthorIds();

    const [rows, total] = await Promise.all([
      Comment.aggregate([
        {
          $match: {
            post: post._id,
            parent: null,
            author: { $nin: hiddenIds },
          },
        },
        ...(cursorMatch ? [{ $match: cursorMatch }] : []),
        { $sort: { createdAt: -1, _id: -1 } },
        { $limit: limit + 1 }, // one extra row tells us whether another page exists
        ...authorLookup,
        {
          $lookup: {
            from: "comments",
            localField: "_id",
            foreignField: "parent",
            as: "replyStats",
            pipeline: [
              { $match: { author: { $nin: hiddenIds } } },
              { $count: "n" },
            ],
          },
        },
        {
          $addFields: {
            replyCount: {
              $ifNull: [{ $arrayElemAt: ["$replyStats.n", 0] }, 0],
            },
          },
        },
      ]),
      // Total (comments + replies) only on the first page
      req.query.cursor
        ? null
        : Comment.countDocuments({
            post: post._id,
            author: { $nin: hiddenIds },
          }),
    ]);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.status(200).json({
      comments: page.map((c) => formatComment(c, req.user?._id)),
      hasMore,
      nextCursor:
        hasMore && last
          ? `${new Date(last.createdAt).getTime()}_${last._id}`
          : null,
      ...(total !== null ? { total } : {}),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// GET /api/comments/:commentId/replies?limit=5&cursor=...  (public)
// Replies under a top-level comment, oldest first.
exports.getReplies = async (req, res) => {
  try {
    const parent = await Comment.findById(req.params.commentId)
      .select("post parent author")
      .lean();

    // Replies only exist under top-level comments
    if (!parent || parent.parent) {
      return res.status(404).json({ message: "Comment not found" });
    }

    const [post, parentAuthorActive] = await Promise.all([
      findCommentablePost(parent.post),
      User.exists({ _id: parent.author, status: "active" }),
    ]);
    if (!post || !parentAuthorActive) {
      return res.status(404).json({ message: "Comment not found" });
    }

    const limit = clampLimit(req.query.limit, REPLY_PAGE_SIZE);

    let cursorMatch = null;
    if (req.query.cursor) {
      const c = parseCursor(req.query.cursor);
      if (!c) return res.status(400).json({ message: "Invalid cursor" });

      cursorMatch = {
        $or: [
          { createdAt: { $gt: c.date } },
          { createdAt: c.date, _id: { $gt: c.id } },
        ],
      };
    }

    const hiddenIds = await getHiddenAuthorIds();

    const rows = await Comment.aggregate([
      { $match: { parent: parent._id, author: { $nin: hiddenIds } } },
      ...(cursorMatch ? [{ $match: cursorMatch }] : []),
      { $sort: { createdAt: 1, _id: 1 } },
      { $limit: limit + 1 },
      ...authorLookup,
      ...replyToLookup,
    ]);

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    res.status(200).json({
      replies: page.map((c) => formatComment(c, req.user?._id)),
      hasMore,
      nextCursor:
        hasMore && last
          ? `${new Date(last.createdAt).getTime()}_${last._id}`
          : null,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// POST /api/posts/:id/comments  { content, parentId? }
exports.createComment = async (req, res) => {
  try {
    const post = await findCommentablePost(req.params.id);
    if (!post) return res.status(404).json({ message: "Post not found" });

    const { content, parentId } = req.body;

    let parent = null; // the top-level comment this will sit under
    let replyTo = null; // set only when replying to a reply
    let replyToUser = null;

    if (parentId) {
      const target = await Comment.findOne({ _id: parentId, post: post._id })
        .select("author parent")
        .lean();
      if (!target) {
        return res.status(404).json({ message: "Comment not found" });
      }

      // Both the comment being answered and its thread root must be visible
      const authorIds = [target.author];
      if (target.parent) {
        const root = await Comment.findById(target.parent)
          .select("author")
          .lean();
        if (!root) {
          return res.status(404).json({ message: "Comment not found" });
        }
        authorIds.push(root.author);
      }

      const activeUsers = await User.find({
        _id: { $in: authorIds },
        status: "active",
      }).select("fullName username");

      if (activeUsers.length !== new Set(authorIds.map(String)).size) {
        return res.status(404).json({ message: "Comment not found" });
      }

      // Max depth is 2: replying to a reply joins the same thread
      parent = target.parent || target._id;
      if (target.parent) {
        replyTo = target.author;
        replyToUser = activeUsers.find((u) => u._id.equals(target.author));
      }
    }

    const comment = await Comment.create({
      post: post._id,
      author: req.user._id,
      content,
      parent,
      replyTo,
    });

    res.status(201).json({
      message: parent ? "Reply added" : "Comment added",
      comment: formatComment(
        {
          ...comment.toObject(),
          author: ownerShape(req.user),
          replyTo: replyToUser
            ? { fullName: replyToUser.fullName, username: replyToUser.username }
            : null,
        },
        req.user._id,
      ),
    });
  } catch (error) {
    if (error.name === "ValidationError") {
      const first = Object.values(error.errors)[0];
      return res
        .status(400)
        .json({ message: first?.message || "Invalid comment" });
    }
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// PATCH /api/comments/:commentId  { content }
exports.editComment = async (req, res) => {
  try {
    const comment = await Comment.findById(req.params.commentId);
    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }

    if (comment.author.toString() !== req.user._id.toString()) {
      return res
        .status(403)
        .json({ message: "You can only edit your own comments" });
    }

    // Editing is only allowed while the post is still public
    if (!(await findCommentablePost(comment.post))) {
      return res.status(404).json({ message: "Comment not found" });
    }

    // content was already trimmed by the validator
    if (req.body.content !== comment.content) {
      comment.content = req.body.content;
      comment.editedAt = new Date();
      await comment.save();
    }

    res.status(200).json({
      message: "Comment updated",
      comment: formatComment(
        { ...comment.toObject(), author: ownerShape(req.user) },
        req.user._id,
      ),
    });
  } catch (error) {
    if (error.name === "ValidationError") {
      const first = Object.values(error.errors)[0];
      return res
        .status(400)
        .json({ message: first?.message || "Invalid comment" });
    }
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// DELETE /api/comments/:commentId
// Deleting a top-level comment also deletes its replies.
exports.deleteComment = async (req, res) => {
  try {
    const comment = await Comment.findById(req.params.commentId).select(
      "author parent",
    );
    if (!comment) {
      return res.status(404).json({ message: "Comment not found" });
    }

    if (comment.author.toString() !== req.user._id.toString()) {
      return res
        .status(403)
        .json({ message: "You can only delete your own comments" });
    }

    // The author filter makes the ownership rule part of the query itself
    await Comment.deleteOne({ _id: comment._id, author: req.user._id });

    if (!comment.parent) {
      await Comment.deleteMany({ parent: comment._id });
    }

    res.status(200).json({ message: "Comment deleted" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};
