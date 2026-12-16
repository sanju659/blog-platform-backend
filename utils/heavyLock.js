const crypto = require("crypto");
const connection = require("../config/redis");

const LOCK_KEY = "lock:heavy-cpu";
const TTL_MS = 60 * 1000; // a crashed holder frees the lock within a minute
const RENEW_MS = 20 * 1000;
const POLL_MS = 1000;
const MAX_WAIT_MS = 30 * 60 * 1000;

// Both scripts only act if the lock still belongs to us
const RENEW_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
end
return 0`;

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs `task` while holding a cross-process lock, so CPU-heavy jobs
// (ffmpeg compression, model inference) never run at the same time.
// Set SERIALIZE_HEAVY_WORK=false to turn the lock off.
const withHeavyLock = async (label, task) => {
  if (process.env.SERIALIZE_HEAVY_WORK === "false") return task();

  const token = crypto.randomUUID();
  const startedWaiting = Date.now();

  while ((await connection.set(LOCK_KEY, token, "PX", TTL_MS, "NX")) !== "OK") {
    if (Date.now() - startedWaiting > MAX_WAIT_MS) {
      throw new Error(`Waited too long for the CPU lock (${label})`);
    }
    await sleep(POLL_MS);
  }

  const waited = Date.now() - startedWaiting;
  if (waited > 2000) {
    console.log(
      `${label}: got the CPU lock after ${Math.round(waited / 1000)}s`,
    );
  }

  const renewer = setInterval(() => {
    connection.eval(RENEW_SCRIPT, 1, LOCK_KEY, token, TTL_MS).catch(() => {});
  }, RENEW_MS);

  try {
    return await task();
  } finally {
    clearInterval(renewer);
    await connection.eval(RELEASE_SCRIPT, 1, LOCK_KEY, token).catch(() => {});
  }
};

module.exports = { withHeavyLock };
