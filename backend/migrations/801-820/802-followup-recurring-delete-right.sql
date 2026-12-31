-- Migration: 802-followup-recurring-delete-right.sql
-- Repeating tasks can be deleted: the Recurring Tasks page gets a Delete right, given to the roles that can already
-- delete one-off tasks (Task Master). Idempotent.
UPDATE dbo.PageDefinitions SET Actions = 'view,create,edit,delete'
 WHERE PageKey = 'followup-recurring-tasks' AND Actions NOT LIKE '%delete%';
GO
UPDATE rr SET CanDelete = 1
  FROM dbo.RoleRights rr
 WHERE rr.SubModule = N'followup-recurring-tasks' AND rr.CanDelete = 0
   AND EXISTS (SELECT 1 FROM dbo.RoleRights t WHERE t.RoleId = rr.RoleId AND t.SubModule = N'task-master' AND t.CanDelete = 1);
GO
PRINT 'Migration 802: repeating tasks can be deleted.';
