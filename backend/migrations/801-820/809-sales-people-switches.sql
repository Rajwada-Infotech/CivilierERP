-- Migration 809: the "Sales Team Lead" and "Salesperson" switches in Approval Setup.
--
-- Until now the code itself named the two roles that may lead a sales team or be given leads (sales_team_lead,
-- sales_person), so nobody with another role could work leads. From now on these switches decide it
-- (services/saAccess.js), set on the Approval Setup screen like the Marketing Head one (migration 649).
--
-- So nobody's access changes, each switch is written naming the one role the code allowed until now. An existing
-- active switch is left as it is. Safe to run again.

INSERT INTO dbo.ApprovalWorkflows (Name, type, modules, LevelsData, active, CreatedBy, CreatedAt, Module, Levels, Status)
SELECT s.Label, 'sequential', N'["' + s.Module + N'"]',
       N'[{"id":1,"label":"' + s.Label + N'","mode":"any","userIds":[],"roles":['
         + ISNULL((SELECT STRING_AGG(N'"' + STRING_ESCAPE(r.RName, 'json') + N'"', N',') FROM dbo.Role r WHERE LOWER(r.RName) = s.RoleName), N'')
         + N']}]',
       1, N'migration 809', SYSDATETIME(), s.Module, 1, 'Active'
FROM (VALUES (N'Sales Team Lead', N'sales-team-lead', N'sales_team_lead'),
             (N'Salesperson', N'salesperson', N'sales_person')) s(Label, Module, RoleName)
WHERE NOT EXISTS (SELECT 1 FROM dbo.ApprovalWorkflows w WHERE w.active = 1 AND w.modules LIKE N'%"' + s.Module + N'"%');
GO
