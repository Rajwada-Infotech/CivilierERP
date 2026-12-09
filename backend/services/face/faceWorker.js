"use strict";
/** Worker thread: runs the face engine for faceWorkerPool. One photo at a time; models load once per worker. */
const { parentPort } = require("worker_threads");
const engine = require("./faceEngine");

parentPort.on("message", async ({ id, dataUrl }) => {
  try {
    const r = await engine.analyseLocal(dataUrl);
    parentPort.postMessage({ id, ok: true, embedding: Array.from(r.embedding), quality: r.quality });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, quality: e instanceof engine.FaceQualityError, message: e.message, code: e.code });
  }
});
