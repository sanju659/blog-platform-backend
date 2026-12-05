const Report = require("../models/Report");
const Post = require("../models/Post");
const { isPubliclyVisible } = require("../utils/postVisibility");
// User reports a post
exports.reportPost = async (req, res) => {
  try {
    const { postId } = req.params;
    const { reason, description } = req.body;

    // Validate reason
    // const validReasons = [
    //   "spam",
    //   "abuse",
    //   "illegal",
    //   "harassment",
    //   "misinformation",
    //   "other",
    // ];
    // if (!reason || !validReasons.includes(reason)) {
    //   return res.status(400).json({
    //     message: `Invalid reason. Must be one of: ${validReasons.join(", ")}`,
    //   });
    // }

    // Check if post exists
    const post = await Post.findById(postId);
    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    // Check if post is already deleted
    if (post.isDeleted) {
      return res.status(400).json({
        message: "This post has already been removed",
      });
    }

    // Only public posts can be reported
    if (!isPubliclyVisible(post)) {
      return res.status(404).json({ message: "Post not found" });
    }

    // Check if user is trying to report their own post
    if (post.author.toString() === req.user._id.toString()) {
      return res.status(400).json({
        message: "You cannot report your own post",
      });
    }

    // Check if user has already reported this post
    const existingReport = await Report.findOne({
      post: postId,
      reportedBy: req.user._id,
    });

    if (existingReport) {
      return res.status(400).json({
        message: "You have already reported this post",
      });
    }

    // Create the report
    const report = await Report.create({
      post: postId,
      reportedBy: req.user._id,
      reason,
      description: description || null,
    });

    const populatedReport = await Report.findById(report._id)
      .populate("post", "title excerpt")
      .populate("reportedBy", "fullName email");

    res.status(201).json({
      message: "Post reported successfully. Our team will review it.",
      report: populatedReport,
    });
  } catch (error) {
    console.error(error);

    // if (error.name === "CastError") {
    //   return res.status(400).json({
    //     message: "Invalid post ID",
    //   });
    // }

    res.status(500).json({
      message: "Server error",
    });
  }
};

// Admin: Get all reports
exports.getAllReports = async (req, res) => {
  try {
    const { status, reason, postId } = req.query;

    // Build filter
    let filter = {};

    // Filter by status
    if (status && ["pending", "reviewed", "dismissed"].includes(status)) {
      filter.status = status;
    } else {
      // By default, show only pending reports
      filter.status = "pending";
    }

    // Filter by reason
    if (
      reason &&
      [
        "spam",
        "abuse",
        "illegal",
        "harassment",
        "misinformation",
        "other",
      ].includes(reason)
    ) {
      filter.reason = reason;
    }

    // Filter by specific post
    if (postId) {
      filter.post = postId;
    }

    const reports = await Report.find(filter)
      .populate("post", "title content excerpt image author")
      .populate("reportedBy", "fullName email image")
      .populate("reviewedBy", "fullName email")
      .populate({
        path: "post",
        populate: {
          path: "author",
          select: "fullName email image",
        },
      })
      .sort({ createdAt: -1 });

    // Group reports by post for better overview
    const reportsByPost = {};
    reports.forEach((report) => {
      if (report.post) {
        const postId = report.post._id.toString();
        if (!reportsByPost[postId]) {
          reportsByPost[postId] = {
            post: report.post,
            reportCount: 0,
            reports: [],
          };
        }
        reportsByPost[postId].reportCount++;
        reportsByPost[postId].reports.push(report);
      }
    });

    res.status(200).json({
      count: reports.length,
      reports,
      groupedByPost: Object.values(reportsByPost),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Server error",
    });
  }
};

// Admin: Get report statistics
exports.getReportStats = async (req, res) => {
  try {
    const [totalReports, pendingReports, reviewedReports, dismissedReports] =
      await Promise.all([
        Report.countDocuments(),
        Report.countDocuments({ status: "pending" }),
        Report.countDocuments({ status: "reviewed" }),
        Report.countDocuments({ status: "dismissed" }),
      ]);

    // Reports by reason
    const reportsByReason = await Report.aggregate([
      {
        $group: {
          _id: "$reason",
          count: { $sum: 1 },
        },
      },
    ]);

    // Most reported posts
    const mostReportedPosts = await Report.aggregate([
      { $match: { status: "pending" } },
      {
        $group: {
          _id: "$post",
          reportCount: { $sum: 1 },
        },
      },
      { $sort: { reportCount: -1 } },
      { $limit: 10 },
    ]);

    // Populate post details
    const populatedMostReported = await Post.populate(mostReportedPosts, {
      path: "_id",
      select: "title author",
      populate: { path: "author", select: "fullName email" },
    });

    res.status(200).json({
      overview: {
        total: totalReports,
        pending: pendingReports,
        reviewed: reviewedReports,
        dismissed: dismissedReports,
      },
      byReason: reportsByReason,
      mostReportedPosts: populatedMostReported.map((item) => ({
        post: item._id,
        reportCount: item.reportCount,
      })),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Server error",
    });
  }
};

// Admin: Get reports for a specific post
exports.getPostReports = async (req, res) => {
  try {
    const { postId } = req.params;

    const reports = await Report.find({ post: postId })
      .populate("reportedBy", "fullName email")
      .populate("reviewedBy", "fullName email")
      .sort({ createdAt: -1 });

    if (reports.length === 0) {
      return res.status(404).json({
        message: "No reports found for this post",
      });
    }

    res.status(200).json({
      count: reports.length,
      reports,
    });
  } catch (error) {
    console.error(error);

    // if (error.name === "CastError") {
    //   return res.status(400).json({
    //     message: "Invalid post ID",
    //   });
    // }

    res.status(500).json({
      message: "Server error",
    });
  }
};

// Admin: Dismiss a report (false report)
exports.dismissReport = async (req, res) => {
  try {
    const { reportId } = req.params;
    const { note } = req.body;

    const report = await Report.findById(reportId);

    if (!report) {
      return res.status(404).json({
        message: "Report not found",
      });
    }

    // Update report status
    report.status = "dismissed";
    report.reviewedBy = req.user._id;
    report.reviewedAt = new Date();
    report.reviewNote = note || "Report dismissed - no violation found";

    await report.save();

    const updatedReport = await Report.findById(reportId)
      .populate("post", "title")
      .populate("reportedBy", "fullName email")
      .populate("reviewedBy", "fullName email");

    res.status(200).json({
      message: "Report dismissed successfully",
      report: updatedReport,
    });
  } catch (error) {
    console.error(error);

    // if (error.name === "CastError") {
    //   return res.status(400).json({
    //     message: "Invalid report ID",
    //   });
    // }

    res.status(500).json({
      message: "Server error",
    });
  }
};

// Admin: Review report and delete post
exports.reviewReport = async (req, res) => {
  try {
    const { reportId } = req.params;
    const { deletionReason, note } = req.body;

    // Validate deletion reason
    // const validDeletionReasons = ["spam", "abuse", "illegal", "violation", "other"];
    // if (!deletionReason || !validDeletionReasons.includes(deletionReason)) {
    //   return res.status(400).json({
    //     message: `Invalid deletion reason. Must be one of: ${validDeletionReasons.join(", ")}`,
    //   });
    // }

    const report = await Report.findById(reportId).populate("post");

    if (!report) {
      return res.status(404).json({
        message: "Report not found",
      });
    }

    if (!report.post) {
      return res.status(404).json({
        message: "Reported post not found",
      });
    }

    // Check if post is already deleted
    if (report.post.isDeleted) {
      return res.status(400).json({
        message: "This post has already been deleted",
      });
    }

    // Soft delete the post
    const post = report.post;
    post.isDeleted = true;
    post.deletedBy = req.user._id;
    post.deletedAt = new Date();
    post.deletionReason = deletionReason;
    await post.save();

    // Mark all pending reports for this post as reviewed
    await Report.updateMany(
      { post: post._id, status: "pending" },
      {
        status: "reviewed",
        reviewedBy: req.user._id,
        reviewedAt: new Date(),
        reviewNote: note || "Post deleted based on report",
      },
    );

    return res.status(200).json({
      message: "Post deleted successfully and all reports marked as reviewed",
      post: {
        id: post._id,
        title: post.title,
        isDeleted: post.isDeleted,
      },
    });
  } catch (error) {
    console.error(error);

    // if (error.name === "CastError") {
    //   return res.status(400).json({
    //     message: "Invalid report ID",
    //   });
    // }

    res.status(500).json({
      message: "Server error",
    });
  }
};
