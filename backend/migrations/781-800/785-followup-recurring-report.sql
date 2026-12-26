-- ============================================================
-- Migration: 785-followup-recurring-report.sql
--
-- Follow-Up › Recurring Report: a day grid of every recurring task (sub-tasks under their parent) against the days of a
-- date range, each cell the period's state — Updated, Not updated (with the reason), Missing, Pending — with totals per
-- task and per person, and a CSV export. Read-only; it reads migration 743 / 784's tables.
--
-- Roles that can see Recurring Tasks get the same view (and export) on the report.
-- Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

MERGE dbo.PageDefinitions AS tgt
USING (VALUES
  ('followup-recurring-report', 'Recurring Report', 'Follow-Up', 'Follow-Up', 'view,export', 7, 1, 'migration-785')
) AS src (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy)
ON tgt.PageKey = src.PageKey
WHEN NOT MATCHED THEN
  INSERT (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (src.PageKey, src.Label, src.Module, src.GroupName, src.Actions, src.SortOrder, src.IsActive, src.CreatedBy, SYSDATETIME());
GO

INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
SELECT rr.RoleId, N'Follow-Up', N'followup-recurring-report',
       MAX(CAST(rr.CanView AS INT)), 0, 0, 0, 0, MAX(CAST(rr.CanView AS INT)), 0
  FROM dbo.RoleRights rr
 WHERE rr.SubModule = N'followup-recurring-tasks'
   AND NOT EXISTS (SELECT 1 FROM dbo.RoleRights x WHERE x.RoleId = rr.RoleId AND x.SubModule = N'followup-recurring-report')
 GROUP BY rr.RoleId;
GO

PRINT 'Migration 785: Recurring Report page.';
