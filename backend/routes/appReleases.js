const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const ApkReader = require("adbkit-apkreader");

const { getPool, sql } = require("../db");
const authenticateToken = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { sendAppUpdate } = require("../services/pushNotifications");

// The folder nginx serves at /downloads/ (docker-compose mounts the host's
// ./apk-releases here read-write for this service). Outside Docker it falls
// back to <repo>/apk-releases.
const APK_DIR = process.env.APK_RELEASES_DIR || path.join(__dirname, "..", "apk-releases");

// One entry per mobile app. fileName is the stable name the file is served
// under (/downloads/<fileName>), so existing download links keep working.
// packageName must match the uploaded APK's own manifest, which stops the
// wrong app's build being published under a different app's name.
const APP_CATALOG = {
  "finance-material": { label: "CivilierERP (Finance & Material)", packageName: "com.rajwadainfotech.civiliererp", fileName: "CivilierERP.apk" },
  admin: { label: "CivilierERP Admin", packageName: "com.rajwadainfotech.civiliererpadmin", fileName: "CivilierERPAdmin.apk" },
  supplier: { label: "CivilierERP Supplier", packageName: "com.rajwadainfotech.civiliererpsupplier", fileName: "CivilierERPSupplier.apk" },
  "fixed-asset": { label: "Civilier Fixed Asset", packageName: "com.rajwadainfotech.civiliererpfixedasset", fileName: "CivilierERPFixedAsset.apk" },
  "follow-up": { label: "Civilier Follow-Up", packageName: "com.rajwadainfotech.civilierfollowup", fileName: "CivilierERPFollowUp.apk" },
  maintenance: { label: "Civilier Home", packageName: "com.rajwadainfotech.civiliermaintenance", fileName: "CivilierERPMaintenance.apk" },
  cwd: { label: "Civilier Work DPR", packageName: "com.rajwadainfotech.civiliercwd", fileName: "CivilierERPWorkDPR.apk" },
  // The Employee Portal app (mobile/employee): listed before its first build, so its builds can be published here.
  employee: { label: "Civilier Employee Portal", packageName: "com.rajwadainfotech.civilieremployee", fileName: "CivilierERPEmployeePortal.apk" },
  // The staff app (mobile/crm): CRM + the Maintenance module; Civilier Home above is the customers' app.
  crm: { label: "Civilier CRM", packageName: "com.rajwadainfotech.civiliercrm", fileName: "CivilierCRM.apk" },
  // The Security Intercom app (mobile/security-intercom): guards, security admins and residents. Listed before its first build.
  "security-intercom": { label: "Civilier Security", packageName: "com.rajwadainfotech.civiliersecurity", fileName: "CivilierSecurity.apk" },
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, os.tmpdir()),
    filename: (_req, _file, cb) => cb(null, `apk-upload-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.tmp`),
  }),
  limits: { fileSize: 250 * 1024 * 1024 },
});

// A build can also come straight from Expo: the form sends the build's artifact link (https://expo.dev/artifacts/eas/…apk)
// in place of a file, and the server downloads it into the same kind of temp file multer writes. Only Expo's artifact
// links are accepted, so the server never fetches an address someone typed in.
const EXPO_ARTIFACT = /^https:\/\/expo\.dev\/artifacts\/eas\/[A-Za-z0-9_-]+\.apk$/;
const MAX_APK_BYTES = 250 * 1024 * 1024;
async function apkFromBuildLink(req, res, next) {
  const link = String(req.body?.buildUrl || "").trim();
  if (req.file || !link) return next();
  if (!EXPO_ARTIFACT.test(link)) return res.status(400).json({ error: "Paste the APK link of an Expo build (https://expo.dev/artifacts/eas/….apk)." });
  const tmp = path.join(os.tmpdir(), `apk-upload-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    const r = await fetch(link, { redirect: "follow" });
    if (!r.ok || !r.body) return res.status(400).json({ error: `Couldn't download that build from Expo (${r.status}).` });
    const out = fs.createWriteStream(tmp);
    let bytes = 0;
    for await (const chunk of r.body) {
      bytes += chunk.length;
      if (bytes > MAX_APK_BYTES) throw new Error("That build is larger than 250 MB.");
      if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
    }
    await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));
    req.file = { path: tmp };
    next();
  } catch (e) {
    await fs.promises.unlink(tmp).catch(() => {});
    res.status(400).json({ error: e.message || "Couldn't download that build from Expo." });
  }
}

const toRelease = (r) => ({
  id: r.AppReleaseId,
  appKey: r.AppKey,
  packageName: r.PackageName,
  versionCode: r.VersionCode,
  versionName: r.VersionName,
  sizeBytes: Number(r.SizeBytes),
  sha256: r.Sha256,
  md5: r.Md5,
  releaseNotes: r.ReleaseNotes,
  mandatory: !!r.IsMandatory,
  isCurrent: !!r.IsCurrent,
  publishedBy: r.PublishedBy,
  publishedAt: r.PublishedAt,
  // Query string busts caches when the same file name is overwritten.
  downloadPath: `/downloads/${r.FileName}?v=${r.VersionCode}`,
});

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const sha = crypto.createHash("sha256");
    const md5 = crypto.createHash("md5");
    const s = fs.createReadStream(filePath);
    s.on("data", (d) => {
      sha.update(d);
      md5.update(d);
    });
    s.on("end", () => resolve({ sha256: sha.digest("hex"), md5: md5.digest("hex") }));
    s.on("error", reject);
  });
}

// GET /latest?app=<appKey> — PUBLIC. Called by each mobile app on launch,
// before/without login, to learn the newest published build of itself.
router.get("/latest", async (req, res) => {
  const appKey = String(req.query.app || "");
  if (!APP_CATALOG[appKey]) return res.status(400).json({ error: "Unknown app." });
  try {
    const pool = getPool();
    const r = await pool.request().input("k", sql.NVarChar(40), appKey).query(
      "SELECT TOP 1 * FROM dbo.AppRelease WHERE AppKey = @k AND IsCurrent = 1 ORDER BY VersionCode DESC",
    );
    if (!r.recordset.length) return res.json({ available: false });
    res.set("Cache-Control", "no-store");
    res.json({ available: true, ...toRelease(r.recordset[0]) });
  } catch (err) {
    console.error("[app-releases] GET /latest error:", err.message);
    res.status(500).json({ error: "Failed to check for updates" });
  }
});

// GET /public — PUBLIC. Every app's current build for the Download Android App page (shared without signing in):
// version, build, size and date only — who published it stays private. An app with nothing published has null.
router.get("/public", async (_req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query("SELECT * FROM dbo.AppRelease WHERE IsCurrent = 1");
    const byKey = new Map(r.recordset.map((x) => [x.AppKey, x]));
    res.set("Cache-Control", "no-store");
    res.json(
      Object.entries(APP_CATALOG).map(([appKey, a]) => {
        const x = byKey.get(appKey);
        const rel = x && toRelease(x);
        return {
          appKey,
          label: a.label,
          // The stable file every build is published under; also where a hand-copied APK sits.
          filePath: `/downloads/${a.fileName}`,
          current: rel
            ? { versionName: rel.versionName, versionCode: rel.versionCode, sizeBytes: rel.sizeBytes, publishedAt: rel.publishedAt, downloadPath: rel.downloadPath }
            : null,
        };
      }),
    );
  } catch (err) {
    console.error("[app-releases] GET /public error:", err.message);
    res.status(500).json({ error: "Failed to load the apps" });
  }
});

// GET /catalog — every app with its current release (APK Manager page).
router.get("/catalog", authenticateToken, requirePageRight("apk-manager", "view"), async (_req, res) => {
  try {
    const pool = getPool();
    const r = await pool.request().query("SELECT * FROM dbo.AppRelease WHERE IsCurrent = 1");
    const byKey = new Map(r.recordset.map((x) => [x.AppKey, toRelease(x)]));
    res.json(
      Object.entries(APP_CATALOG).map(([appKey, a]) => ({
        appKey,
        label: a.label,
        packageName: a.packageName,
        current: byKey.get(appKey) || null,
      })),
    );
  } catch (err) {
    console.error("[app-releases] GET /catalog error:", err.message);
    res.status(500).json({ error: "Failed to load apps" });
  }
});

// GET / — release history, optionally for one app.
router.get("/", authenticateToken, requirePageRight("apk-manager", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const request = pool.request();
    let where = "";
    if (req.query.app) {
      request.input("k", sql.NVarChar(40), String(req.query.app));
      where = "WHERE AppKey = @k";
    }
    const r = await request.query(`SELECT * FROM dbo.AppRelease ${where} ORDER BY PublishedAt DESC, AppReleaseId DESC`);
    res.json(r.recordset.map(toRelease));
  } catch (err) {
    console.error("[app-releases] GET / error:", err.message);
    res.status(500).json({ error: "Failed to load releases" });
  }
});

// POST / — publish a new build. multipart: file (.apk), appKey, releaseNotes,
// mandatory, notify. The version comes from the APK itself, never from the form.
// Unless notify is "false", every phone of that app still on an older build gets
// an "Update available" push; the response carries how many were reached.
router.post(
  "/",
  authenticateToken,
  requirePageRight("apk-manager", "create"),
  upload.single("file"),
  apkFromBuildLink,
  async (req, res) => {
    // Only ever the temp file multer wrote (diskStorage above) — never a path taken from the request.
    const uploaded = req.file?.path ? path.resolve(req.file.path) : null;
    const tmp = uploaded && uploaded.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(uploaded).startsWith("apk-upload-") ? uploaded : null;
    const cleanup = () => tmp && fs.promises.unlink(tmp).catch(() => {});
    try {
      const appKey = String(req.body?.appKey || "");
      const app = APP_CATALOG[appKey];
      if (!app) return (await cleanup(), res.status(400).json({ error: "Choose which app this build is for." }));
      if (!req.file || !tmp) return (await cleanup(), res.status(400).json({ error: "Attach the .apk file, or paste the Expo build's APK link." }));

      let manifest;
      try {
        const reader = await ApkReader.open(tmp);
        manifest = await reader.readManifest();
      } catch (e) {
        await cleanup();
        return res.status(400).json({ error: "That file isn't a readable Android APK." });
      }
      if (manifest.package !== app.packageName) {
        await cleanup();
        return res.status(400).json({
          error: `This APK is for "${manifest.package}", but ${app.label} is "${app.packageName}". Pick the right app or file.`,
        });
      }
      const versionCode = Number(manifest.versionCode);
      if (!Number.isInteger(versionCode) || versionCode <= 0) {
        await cleanup();
        return res.status(400).json({ error: "Couldn't read a version code from this APK." });
      }

      const pool = getPool();
      const latest = await pool.request().input("k", sql.NVarChar(40), appKey).query(
        "SELECT ISNULL(MAX(VersionCode), 0) AS maxCode FROM dbo.AppRelease WHERE AppKey = @k",
      );
      const maxCode = latest.recordset[0].maxCode;
      if (versionCode <= maxCode) {
        await cleanup();
        return res.status(400).json({
          error: `Version code ${versionCode} is not newer than the published ${maxCode}. Android only installs a higher version code over an existing app, so build a new one.`,
        });
      }

      const { sha256, md5 } = await hashFile(tmp);
      const sizeBytes = (await fs.promises.stat(tmp)).size;

      // Write next to the destination then rename, so a download in flight
      // never sees a half-written file.
      await fs.promises.mkdir(APK_DIR, { recursive: true });
      const dest = path.join(APK_DIR, app.fileName);
      const partial = `${dest}.uploading`;
      await fs.promises.copyFile(tmp, partial);
      await fs.promises.rename(partial, dest);
      await cleanup();

      const actor = req.user?.email || req.user?.name || "system";
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        await new sql.Request(tx).input("k", sql.NVarChar(40), appKey).query(
          "UPDATE dbo.AppRelease SET IsCurrent = 0 WHERE AppKey = @k",
        );
        const ins = await new sql.Request(tx)
          .input("k", sql.NVarChar(40), appKey)
          .input("pkg", sql.NVarChar(150), manifest.package)
          .input("vc", sql.Int, versionCode)
          .input("vn", sql.NVarChar(50), manifest.versionName ? String(manifest.versionName).slice(0, 50) : null)
          .input("fn", sql.NVarChar(150), app.fileName)
          .input("sz", sql.BigInt, sizeBytes)
          .input("sha", sql.Char(64), sha256)
          .input("md5", sql.Char(32), md5)
          .input("notes", sql.NVarChar(2000), req.body?.releaseNotes ? String(req.body.releaseNotes).slice(0, 2000) : null)
          .input("mand", sql.Bit, String(req.body?.mandatory) === "true" || req.body?.mandatory === "1" ? 1 : 0)
          .input("by", sql.NVarChar(150), actor).query(`
            INSERT INTO dbo.AppRelease
              (AppKey, PackageName, VersionCode, VersionName, FileName, SizeBytes, Sha256, Md5, ReleaseNotes, IsMandatory, IsCurrent, PublishedBy)
            OUTPUT INSERTED.*
            VALUES (@k, @pkg, @vc, @vn, @fn, @sz, @sha, @md5, @notes, @mand, 1, @by)
          `);
        await tx.commit();
        const rel = ins.recordset[0];
        const wantNotify = !(String(req.body?.notify) === "false" || req.body?.notify === "0");
        const notified = wantNotify
          ? await sendAppUpdate({ appKey, appLabel: app.label, versionCode: rel.VersionCode, versionName: rel.VersionName, mandatory: !!rel.IsMandatory, notes: rel.ReleaseNotes })
          : null;
        res.status(201).json({ ...toRelease(rel), notified });
      } catch (dbErr) {
        try { await tx.rollback(); } catch (_) { /* already rolled back */ }
        throw dbErr;
      }
    } catch (err) {
      await cleanup();
      console.error("[app-releases] POST error:", err.message);
      res.status(500).json({ error: err.message });
    }
  },
);

// POST /:id/notify — announce a published build again to the phones still on an older one (people who ignored the
// first push, or phones that registered since). Only the app's current build can be announced.
router.post("/:id/notify", authenticateToken, requirePageRight("apk-manager", "edit"), async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Unknown build." });
    const r = await getPool().request().input("id", sql.Int, id).query("SELECT * FROM dbo.AppRelease WHERE AppReleaseId = @id");
    const rel = r.recordset[0];
    if (!rel) return res.status(404).json({ error: "That build no longer exists." });
    if (!rel.IsCurrent) return res.status(400).json({ error: "Only the current build can be announced." });
    const notified = await sendAppUpdate({
      appKey: rel.AppKey,
      appLabel: APP_CATALOG[rel.AppKey]?.label,
      versionCode: rel.VersionCode,
      versionName: rel.VersionName,
      mandatory: !!rel.IsMandatory,
      notes: rel.ReleaseNotes,
    });
    res.json({ notified });
  } catch (err) {
    console.error("[app-releases] notify error:", err.message);
    res.status(500).json({ error: "Couldn't send the update notification." });
  }
});

// PATCH /:id — edit release notes / the mandatory flag of a published build.
router.patch("/:id", authenticateToken, requirePageRight("apk-manager", "edit"), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const r = await pool.request()
      .input("id", sql.Int, id)
      .input("notes", sql.NVarChar(2000), req.body?.releaseNotes != null ? String(req.body.releaseNotes).slice(0, 2000) : null)
      .input("mand", sql.Bit, req.body?.mandatory ? 1 : 0).query(`
        UPDATE dbo.AppRelease SET ReleaseNotes = @notes, IsMandatory = @mand
        OUTPUT INSERTED.* WHERE AppReleaseId = @id
      `);
    if (!r.recordset.length) return res.status(404).json({ error: "Release not found" });
    res.json(toRelease(r.recordset[0]));
  } catch (err) {
    console.error("[app-releases] PATCH error:", err.message);
    res.status(500).json({ error: "Failed to update release" });
  }
});

module.exports = router;
