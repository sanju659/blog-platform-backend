const { signedGetUrl } = require("./storage");

const isOwnerOrAdmin = (post, viewer) => {
  if (!viewer) return false;
  if (viewer.role === "admin") return true;

  const authorId = post.author?._id ?? post.author;
  return !!authorId && String(authorId) === String(viewer._id);
};

// Public items keep their stored URL. Private items get a presigned URL, but only
// for the author and admins. Internal fields (key, visibility) are never returned.
const serializeMedia = (media = [], canSeePrivate) =>
  Promise.all(
    media.map(async (item) => {
      const { key, visibility, ...rest } = item;

      if (visibility !== "private") return rest;

      let url = null;
      if (canSeePrivate && key) {
        try {
          url = await signedGetUrl(key);
        } catch (err) {
          console.error("Could not sign media URL:", err.message);
        }
      }
      return { ...rest, url };
    }),
  );

const serializePost = async (post, viewer) => {
  const obj =
    typeof post.toObject === "function" ? post.toObject() : { ...post };
  obj.media = await serializeMedia(obj.media, isOwnerOrAdmin(obj, viewer));
  return obj;
};

module.exports = { serializePost };
