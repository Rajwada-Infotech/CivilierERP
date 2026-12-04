"use strict";

// Land Management pipeline — one workflow per land property (Land ID).
//   GET  /stats                     dashboard counts and recent land properties
//   GET  /:id                       header, every pipeline step with its status and gate, warnings
//   POST /:id/steps/:code           move a step: In Progress / Pending Verification / Completed /
//                                   Correction Required / Skipped (with a reason)
//   POST /:id/hold                  put the land on hold (category, reason)
//   POST /:id/resume                resume it
//   GET  /:id/audit                 the land's audit trail
//   POST /:id/ownership/change      step 5: first owner, or one change of ownership (sale, inheritance, gift…)
//   POST /:id/ownership/undo        step 5: undo the latest unverified change
//   POST /:id/ownership-transfer    step 23: the same change from the approved registered deed
//   POST /:id/final-checks/init     step 27: the final verification list
//   GET  /:id/register              step 29: the current land register and its snapshots; POST …/snapshot updates it
//   POST /:id/cancel                cancel the transaction (approve right); nothing is deleted
//   POST /enquiries/:id/convert     turn an enquiry into a land property (new Land ID)
//
// Gates are checked here, never only in the browser. A step completes only when every earlier step is
// Completed or Skipped and its own gate passes; reopening a finished step sends the finished steps after
// it back for re-verification (their history stays).

const express = require("express");
const apiRateLimit = require("../../middleware/apiRateLimit");
const projectGuard = require("./projectGuard");
// The routes live in ./landPipeline/<section>.js and are mounted here in the original order (route order matters).
const router = express.Router();
router.use(apiRateLimit);
// Project access (User / Role Project Access): a restricted user reaches only lands / enquiries of their projects.
router.use(async (req, _res, next) => { try { req.legalScope = await projectGuard.getProjectScope(req.user); } catch { /* unrestricted */ } next(); });

router.use(require("./landPipeline/overview"));
router.use(require("./landPipeline/ownership"));
router.use(require("./landPipeline/register"));
router.use(require("./landPipeline/acquisition"));
router.use(require("./landPipeline/deedProcess"));
router.use(require("./landPipeline/registrySearch"));
router.use(require("./landPipeline/postRegistration"));
router.use(require("./landPipeline/clearance"));

module.exports = router;
module.exports.recordCompanyTransfer = require("./landPipeline/postRegistration").recordCompanyTransfer;
