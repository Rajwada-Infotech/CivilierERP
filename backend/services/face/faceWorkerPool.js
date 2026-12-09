"use strict";
/**
 * Small pool of worker threads for face analysis. Punch photos are queued and spread over FACE_WORKERS threads
 * (default: 2, at most CPU count − 1), so many employees punching at once is handled in parallel and the main
 * thread stays free for every other ERP request. A worker that dies is replaced and its job retried once.
 */
const os = require("os");
const path = require("path");
const { Worker } = require("worker_threads");

const size = () => {
  const v = process.env.FACE_WORKERS;
  if (v === "0") return 0;
  const n = Number(v) || 2;
  return Math.max(1, Math.min(n, Math.max(1, os.cpus().length - 1)));
};
const MAX_QUEUE = () => Number(process.env.FACE_QUEUE_MAX) || 500;
const TIMEOUT_MS = () => Number(process.env.FACE_TIMEOUT_MS) || 30_000;

const workers = []; // { w, job }
const queue = [];
let seq = 0;

const enabled = () => size() > 0;

function spawn() {
  const slot = { w: new Worker(path.join(__dirname, "faceWorker.js")), job: null };
  slot.w.unref();
  slot.w.on("message", (m) => finish(slot, m));
  slot.w.on("error", (e) => crash(slot, e));
  slot.w.on("exit", (code) => { if (code !== 0) crash(slot, new Error(`Face worker stopped (${code})`)); });
  workers.push(slot);
  return slot;
}

function crash(slot, err) {
  const i = workers.indexOf(slot);
  if (i < 0) return;
  workers.splice(i, 1);
  const job = slot.job;
  slot.job = null;
  if (job) {
    clearTimeout(job.timer);
    if (job.retried) job.reject(err);
    else { job.retried = true; queue.unshift(job); }
  }
  pump();
}

function finish(slot, m) {
  const job = slot.job;
  slot.job = null;
  if (job && job.id === m.id) {
    clearTimeout(job.timer);
    if (m.ok) job.resolve({ embedding: Float32Array.from(m.embedding), quality: m.quality });
    else {
      const { FaceQualityError } = require("./faceEngine");
      job.reject(m.quality ? new FaceQualityError(m.message, m.code) : new Error(m.message));
    }
  }
  pump();
}

function pump() {
  while (queue.length) {
    let slot = workers.find((x) => !x.job);
    if (!slot && workers.length < size()) slot = spawn();
    if (!slot) return;
    const job = queue.shift();
    slot.job = job;
    job.timer = setTimeout(() => { slot.w.terminate(); }, TIMEOUT_MS()); // terminate → exit ≠ 0 → crash() retries / rejects
    slot.w.postMessage({ id: job.id, dataUrl: job.dataUrl });
  }
}

function run(dataUrl) {
  if (queue.length >= MAX_QUEUE()) {
    const e = new Error("Too many punches are being checked right now. Please try again in a minute.");
    e.status = 503;
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    queue.push({ id: ++seq, dataUrl, resolve, reject, retried: false });
    pump();
  });
}

module.exports = { run, enabled };
