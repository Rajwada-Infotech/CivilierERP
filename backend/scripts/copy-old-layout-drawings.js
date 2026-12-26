// Layout Drawings (migration 781): every drawing uploaded the old way — a room's in Flat Master (RoomMaster.Blueprint*),
// a floor's in Floor Master (CrmProjectAutoSetupFloor / DprFloorMaster .Blueprint*) — and whether it is in
// dbo.DprLayoutDrawing yet. Migration 781 copied active floors and rooms whose unit has a project; this copies the rest.
//   Preview by default.  APPLY=1 to copy the missing ones.
// A place holds one drawing: where a drawing is already there (e.g. a setup floor and a Floor Master floor of the same
// block and number), the one already there is kept and the other is listed as "place taken".
const { connectDB, getPool } = require("../db");

(async () => {
  await connectDB();
  const pool = getPool();
  const apply = process.env.APPLY === "1";

  // One row per old drawing: where it would go and whether it's there.
  const OLD = `
    SELECT 'room' AS Kind, CONCAT('Flat Master room ', r.Id) AS Source, ISNULL(ep.name, '(no project)') AS Project,
           CONCAT(ISNULL(u.UnitName, '(no unit)'), ' · ', r.RoomName) AS Place, r.BlueprintFileName AS FileName,
           'room' AS ScopeLevel, COALESCE(u.ProjectId, r.ProjectId) AS ProjectId, COALESCE(u.BlockId, r.BlockId) AS BlockId,
           CAST(NULL AS INT) AS FloorNo, r.UnitId, r.Id AS RoomId,
           r.BlueprintMimeType AS MimeType, r.BlueprintFileData AS FileData, r.BlueprintUploadedAt AS UploadedAt,
           N'Flat Master' AS UploadedBy, 1 AS Pri
      FROM dbo.RoomMaster r
      LEFT JOIN dbo.UnitMaster u ON u.Id = r.UnitId
      LEFT JOIN dbo.enterprise ep ON ep.id = COALESCE(u.ProjectId, r.ProjectId)
     WHERE r.BlueprintFileData IS NOT NULL
    UNION ALL
    SELECT 'floor', CONCAT('Auto Project Setup floor ', f.Id, CASE WHEN f.IsActive = 1 THEN '' ELSE ' (inactive)' END),
           ISNULL(ep.name, '(no project)'), CONCAT(ISNULL(b.BlockName, 'Block ' + CAST(f.BlockId AS VARCHAR(10))), ' · Floor ', f.FloorNo),
           f.BlueprintFileName, 'floor', f.ProjectId, f.BlockId, f.FloorNo, NULL, NULL,
           f.BlueprintMimeType, f.BlueprintFileData, f.BlueprintUploadedAt, N'Floor Master', 2
      FROM dbo.CrmProjectAutoSetupFloor f
      LEFT JOIN dbo.BlockMaster b ON b.Id = f.BlockId
      LEFT JOIN dbo.enterprise ep ON ep.id = f.ProjectId
     WHERE f.BlueprintFileData IS NOT NULL
    UNION ALL
    SELECT 'floor', CONCAT('Floor Master floor ', m.Id, CASE WHEN m.IsActive = 1 THEN '' ELSE ' (inactive)' END),
           ISNULL(ep.name, '(no project)'), CONCAT(ISNULL(b.BlockName, 'All blocks'), ' · Floor ', m.FloorNo),
           m.BlueprintFileName, 'floor', m.ProjectId, m.BlockId, m.FloorNo, NULL, NULL,
           m.BlueprintMimeType, m.BlueprintFileData, m.BlueprintUploadedAt, N'Floor Master', 3
      FROM dbo.DprFloorMaster m
      LEFT JOIN dbo.BlockMaster b ON b.Id = m.BlockId
      LEFT JOIN dbo.enterprise ep ON ep.id = m.ProjectId
     WHERE m.BlueprintFileData IS NOT NULL`;
  const SAME_PLACE = `d.ProjectId = o.ProjectId AND d.ScopeLevel = o.ScopeLevel
    AND ((d.BlockId IS NULL AND o.BlockId IS NULL) OR d.BlockId = o.BlockId)
    AND ((d.FloorNo IS NULL AND o.FloorNo IS NULL) OR d.FloorNo = o.FloorNo)
    AND ((d.RoomId IS NULL AND o.RoomId IS NULL) OR d.RoomId = o.RoomId)`;
  const STATUS = `
    CASE WHEN o.ProjectId IS NULL THEN 'no project'
         WHEN o.ScopeLevel = 'room' AND o.UnitId IS NULL THEN 'room has no unit'
         WHEN EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing d WHERE ${SAME_PLACE} AND d.FileName = o.FileName) THEN 'copied'
         WHEN EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing d WHERE ${SAME_PLACE}) THEN 'place taken'
         ELSE 'missing' END`;

  const rows = (await pool.request().query(`SELECT o.Kind, o.Source, o.Project, o.Place, o.FileName, ${STATUS} AS Status FROM (${OLD}) o ORDER BY o.Project, o.Kind, o.Place`)).recordset;
  const now = (await pool.request().query("SELECT ScopeLevel, COUNT(*) AS N FROM dbo.DprLayoutDrawing GROUP BY ScopeLevel")).recordset;
  console.log(`Layout Drawings now: ${now.map((x) => `${x.ScopeLevel} ${x.N}`).join(", ") || "none"}`);
  if (!rows.length) { console.log("No drawings were uploaded the old way (Flat Master / Floor Master)."); process.exit(0); }

  console.log(`\nOld drawings: ${rows.length}`);
  for (const r of rows) {
    console.log(`  ${r.Status.padEnd(16)} ${String(r.Project).slice(0, 28).padEnd(28)} ${String(r.Place).slice(0, 40).padEnd(40)} ${r.FileName}   [${r.Source}]`);
  }
  const missing = rows.filter((r) => r.Status === "missing").length;
  console.log(`\nCopied ${rows.filter((r) => r.Status === "copied").length} · missing ${missing} · place taken ${rows.filter((r) => r.Status === "place taken").length} · can't place ${rows.filter((r) => r.Status === "no project" || r.Status === "room has no unit").length}`);

  if (!apply) {
    console.log(missing ? "\nPreview only. Re-run with APPLY=1 to copy the missing ones." : "\nNothing missing.");
    process.exit(0);
  }
  if (!missing) { console.log("\nNothing to copy."); process.exit(0); }

  // Copy the missing ones, one place at a time (a room's first, then setup floors, then Floor Master floors).
  const res = await pool.request().query(`
    INSERT INTO dbo.DprLayoutDrawing (ScopeLevel, ProjectId, BlockId, FloorNo, UnitId, RoomId, FileName, MimeType, FileData, FileSize, UploadedBy, UploadedAt)
    SELECT ScopeLevel, ProjectId, BlockId, FloorNo, UnitId, RoomId, ISNULL(FileName, 'drawing'), ISNULL(MimeType, 'application/octet-stream'),
           FileData, (LEN(FileData) * 3) / 4, UploadedBy, ISNULL(UploadedAt, SYSDATETIME())
      FROM (SELECT o.*, ${STATUS} AS Status,
                   ROW_NUMBER() OVER (PARTITION BY o.ProjectId, o.ScopeLevel, o.BlockId, o.FloorNo, o.RoomId ORDER BY o.Pri, o.UploadedAt DESC) AS Rn
              FROM (${OLD}) o) x
     WHERE x.Status = 'missing' AND x.Rn = 1`);
  console.log(`\nCopied ${res.rowsAffected[0]} drawing(s) into Layout Drawings.`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
