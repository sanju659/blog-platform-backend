// The single definition of "publicly visible".
// Every public read of posts (lists, profiles, feed, reactions, comments) must use it.
const PUBLIC_POST_FILTER = Object.freeze({
  published: true,
  isDeleted: false,
  moderationStatus: "approved",
});

const publicPostFilter = (extra = {}) => ({ ...PUBLIC_POST_FILTER, ...extra });

const isPubliclyVisible = (post) =>
  !!post &&
  post.published === true &&
  !post.isDeleted &&
  post.moderationStatus === "approved";

module.exports = { PUBLIC_POST_FILTER, publicPostFilter, isPubliclyVisible };
