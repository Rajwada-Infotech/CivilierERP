"use strict";

const logger = require("./logger");
const { getRedis } = require("./redis");
const { runTicketEscalationJob } = require("./services/ticketEscalationService");
const { runRecordsRetentionJob } = require("./services/recordsRetentionService");
const { runWorkerRetentionJob } = require("./services/workerRetentionService");
const { runDeedOverdueJob, runDeedSearchOverdueJob, runPostRegOverdueJob, runDeedSearchDueSoonJob, runActivityDueJob } = require("./services/legalDeedOverdue");
const { getPool } = require("./db");
const { runFollowupRecurringJob } = require("./services/followupRecurring");

let workerInterval = null;
let ticketEscalationInterval = null;
let recordsRetentionInterval = null;
let workerRetentionInterval = null;
let crmRefundSettlementInterval = null;
let followupRecurringInterval = null;
let followupRecurringRunning = false;
let workerRunning = false;
let crmRefundSettlementRunning = false;
// Logged once per process lifetime (not every 5-minute tick) - see
// settleApprovedCrmReceivedPayments's "orphaned" count in crmPayments.js.
let loggedOrphanedReceivedPayments = false;

const RECORDS_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000; // once a day is plenty for a 7-day grace window
const WORKER_RETENTION_INTERVAL_MS = 24 * 60 * 60 * 1000; // once a day is plenty for a 4-month window
const CRM_REFUND_SETTLEMENT_INTERVAL_MS = 5 * 60 * 1000;
// Follow-up recurring tasks: opens the periods' updates, closes ended ones as Missing, sends the reminders. Every few
// minutes, so a day's period closes and the next opens soon after midnight (India time) and reminders go on time.
const FOLLOWUP_RECURRING_INTERVAL_MS = 5 * 60 * 1000;

async function runFollowupRecurring() {
  if (followupRecurringRunning) return; // a slow pass is not overlapped
  followupRecurringRunning = true;
  try {
    const r = await runFollowupRecurringJob(getPool());
    if (r.opened || r.missed || r.reminded) logger.info({ event: "WORKER_FOLLOWUP_RECURRING", ...r }, "Follow-up recurring tasks");
  } catch (err) {
    // Before migration 743 the tables don't exist yet: nothing to do.
    if (!/Invalid object name 'dbo\.FollowUpRecurring/i.test(err?.message || "")) {
      logger.error({ event: "WORKER_FOLLOWUP_RECURRING_ERROR", err }, "Follow-up recurring tasks job failed");
    }
  } finally {
    followupRecurringRunning = false;
  }
}

async function settlePaidCrmRefunds() {
  if (crmRefundSettlementRunning) return;
  crmRefundSettlementRunning = true;
  try {
    // The NewPayment approval hook intentionally keeps refund synchronization
    // non-fatal after money has moved. Retry any missed syncs from the worker.
    const { settlePaidRefunds } = require("./routes/crmRefunds");
    await settlePaidRefunds(getPool(), "CRM system");
    const { settleApprovedCrmReceivedPayments } = require("./routes/crmPayments");
    const result = await settleApprovedCrmReceivedPayments(getPool(), "CRM system");
    if (result.failed) {
      logger.warn({ event: "WORKER_CRM_RECEIVED_PAYMENT_RETRY", ...result }, "Some approved CRM payment follow-ups still need recovery");
    }
    if (result.orphaned && !loggedOrphanedReceivedPayments) {
      loggedOrphanedReceivedPayments = true;
      logger.warn(
        { event: "WORKER_CRM_RECEIVED_PAYMENT_ORPHANED", orphaned: result.orphaned },
        "Some approved CRM received payments reference a deleted Booking/Milestone and can never be recovered - excluded from retry (logged once per server start, not every cycle)",
      );
    }
    const { retryConfirmedPendingMoneyReceipts } = require("./services/crmMoneyReceiptWorkflow");
    const mrResult = await retryConfirmedPendingMoneyReceipts(getPool(), "CRM system");
    if (mrResult.failed) {
      logger.warn({ event: "WORKER_CRM_MONEY_RECEIPT_RETRY", ...mrResult }, "Some confirmed CRM money receipts still need recovery");
    }
  } catch (err) {
    logger.error({ event: "WORKER_CRM_REFUND_SETTLEMENT_ERROR", err }, "CRM refund settlement recovery failed");
  } finally {
    crmRefundSettlementRunning = false;
  }
}

function getTicketEscalationIntervalMs() {
  const configured = Number(process.env.TICKET_ESCALATION_INTERVAL_MS);
  return Number.isInteger(configured) && configured > 0
    ? configured
    : 5 * 60 * 1000;
}

async function decayEngagement() {
  try {
    const redis = await getRedis();
    const members = await redis.zrangebyscore(
      "engagement:score",
      "-inf",
      "+inf",
      "WITHSCORES",
    );
    if (!members || members.length === 0) return;

    const pipeline = redis.pipeline();
    for (let i = 0; i < members.length; i += 2) {
      const member = members[i];
      const score = parseFloat(members[i + 1]);
      const decayed = score * 0.9;
      if (decayed < 1) {
        pipeline.zrem("engagement:score", member);
      } else {
        pipeline.zadd("engagement:score", decayed, member);
      }
    }
    await pipeline.exec();
    logger.info(
      { event: "WORKER_DECAY_DONE", count: members.length / 2 },
      "Engagement decay complete",
    );
  } catch (err) {
    logger.error(
      { event: "WORKER_DECAY_ERROR", err },
      "decayEngagement failed",
    );
  }
}

async function cleanupInactiveUsers() {
  try {
    const redis = await getRedis();
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;

    const keys = await redis.keys("engagement:last:*");
    if (!keys || keys.length === 0) return;

    const pipeline = redis.pipeline();
    keys.forEach((k) => pipeline.get(k));
    const results = await pipeline.exec();

    const removePipeline = redis.pipeline();
    let removed = 0;
    keys.forEach((key, idx) => {
      const ts = parseInt(results[idx][1], 10);
      if (!ts || ts < cutoff) {
        const userId = key.replace("engagement:last:", "");
        removePipeline.del(key);
        removePipeline.zrem("engagement:score", userId);
        removed++;
      }
    });

    if (removed > 0) await removePipeline.exec();
    logger.info(
      { event: "WORKER_CLEANUP_DONE", removed },
      "Inactive user cleanup complete",
    );
  } catch (err) {
    logger.error(
      { event: "WORKER_CLEANUP_ERROR", err },
      "cleanupInactiveUsers failed",
    );
  }
}

async function startWorker() {
  if (workerRunning) return;
  workerRunning = true;

  logger.info({ event: "WORKER_STARTED" }, "Redis Worker starting — decay & cleanup every hour");

  try {
    logger.info({ event: "WORKER_INIT" }, "Running initial decay & cleanup...");
    await decayEngagement();
    await cleanupInactiveUsers();
    await runTicketEscalationJob();
    await runRecordsRetentionJob();
    await runWorkerRetentionJob();
    await settlePaidCrmRefunds();
    await runDeedOverdueJob().catch((e) => logger.error({ event: "WORKER_DEED_OVERDUE_ERROR", err: e }, "Deed overdue alerts failed"));
    await runDeedSearchOverdueJob().catch((e) => logger.error({ event: "WORKER_DEED_SEARCH_OVERDUE_ERROR", err: e }, "Deed search overdue alerts failed"));
    await runPostRegOverdueJob().catch((e) => logger.error({ event: "WORKER_POSTREG_OVERDUE_ERROR", err: e }, "Post-registration overdue alerts failed"));
    await runDeedSearchDueSoonJob().catch((e) => logger.error({ event: "WORKER_DEED_SEARCH_DUE_ERROR", err: e }, "Deed search due-soon alerts failed"));
    await runActivityDueJob().catch((e) => logger.error({ event: "WORKER_LEGAL_ACTIVITY_DUE_ERROR", err: e }, "Legal activity reminders failed"));
    await runFollowupRecurring();
    logger.info({ event: "WORKER_INIT_DONE" }, "Initial decay & cleanup complete");
  } catch (err) {
    logger.error({ event: "WORKER_INIT_ERROR", err }, "Worker init failed");
  }

  workerInterval = setInterval(async () => {
    try {
      const redis = await getRedis();
      await redis.set("worker:heartbeat", Date.now(), "EX", 7200);
      logger.debug({ event: "WORKER_HEARTBEAT" }, "Worker heartbeat sent");

      logger.info({ event: "WORKER_DECAY_START" }, "Running engagement decay...");
      await decayEngagement();

      logger.info(
        { event: "WORKER_CLEANUP_START" },
        "Running inactive user cleanup...",
      );
      await cleanupInactiveUsers();
      await runDeedOverdueJob().catch((e) => logger.error({ event: "WORKER_DEED_OVERDUE_ERROR", err: e }, "Deed overdue alerts failed"));
    await runDeedSearchOverdueJob().catch((e) => logger.error({ event: "WORKER_DEED_SEARCH_OVERDUE_ERROR", err: e }, "Deed search overdue alerts failed"));
    await runPostRegOverdueJob().catch((e) => logger.error({ event: "WORKER_POSTREG_OVERDUE_ERROR", err: e }, "Post-registration overdue alerts failed"));
    await runDeedSearchDueSoonJob().catch((e) => logger.error({ event: "WORKER_DEED_SEARCH_DUE_ERROR", err: e }, "Deed search due-soon alerts failed"));
    await runActivityDueJob().catch((e) => logger.error({ event: "WORKER_LEGAL_ACTIVITY_DUE_ERROR", err: e }, "Legal activity reminders failed"));
    } catch (err) {
      logger.error({ event: "WORKER_ERROR", err }, "Worker interval crashed");
    }
  }, 3600000);

  ticketEscalationInterval = setInterval(async () => {
    try {
      await runTicketEscalationJob();
    } catch (err) {
      const isPoolTimeout =
        err?.name === "TimeoutError" ||
        /operation timed out/i.test(err?.message || "");

      logger.error(
        { event: "WORKER_TICKET_ESCALATION_ERROR", err, isPoolTimeout },
        isPoolTimeout
          ? "Ticket escalation interval crashed — DB connection pool did not " +
              "hand out a connection in time (pool likely exhausted or " +
              "holding a dead connection). The pool health watchdog in " +
              "db.js should recover this automatically within ~30s; if it " +
              "recurs constantly, check DB_SERVER reachability and pool " +
              "stats via getPoolStats()."
          : "Ticket escalation interval crashed",
      );
    }
  }, getTicketEscalationIntervalMs());

  recordsRetentionInterval = setInterval(async () => {
    try {
      await runRecordsRetentionJob();
    } catch (err) {
      logger.error(
        { event: "WORKER_RECORDS_RETENTION_ERROR", err },
        "Records retention interval crashed",
      );
    }
  }, RECORDS_RETENTION_INTERVAL_MS);

  workerRetentionInterval = setInterval(async () => {
    try {
      await runWorkerRetentionJob();
    } catch (err) {
      logger.error(
        { event: "WORKER_LABOUR_RETENTION_ERROR", err },
        "Labour worker retention interval crashed",
      );
    }
  }, WORKER_RETENTION_INTERVAL_MS);

  crmRefundSettlementInterval = setInterval(settlePaidCrmRefunds, CRM_REFUND_SETTLEMENT_INTERVAL_MS);
  followupRecurringInterval = setInterval(runFollowupRecurring, FOLLOWUP_RECURRING_INTERVAL_MS);
}

function stopWorker() {
  if (!workerRunning) return;
  clearInterval(workerInterval);
  clearInterval(ticketEscalationInterval);
  clearInterval(recordsRetentionInterval);
  clearInterval(workerRetentionInterval);
  clearInterval(crmRefundSettlementInterval);
  clearInterval(followupRecurringInterval);
  followupRecurringInterval = null;
  workerInterval = null;
  ticketEscalationInterval = null;
  recordsRetentionInterval = null;
  workerRetentionInterval = null;
  crmRefundSettlementInterval = null;
  workerRunning = false;
  logger.info({ event: "WORKER_STOPPED" }, "Redis worker stopped");
}

function isRunning() {
  return workerRunning;
}

module.exports = { startWorker, stopWorker, isRunning };
