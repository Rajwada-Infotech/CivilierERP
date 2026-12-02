-- Migration 741: add 'post-approval' action to work-done and fund-transfer in PageDefinitions.
--
-- backend/routes/engineering.js (work-done) and backend/routes/fundTransfer.js
-- (fund-transfer) + src/pages/finance/FundTransfer.tsx enforce resolveAllowPostApproval(),
-- but migrations 167/173/292 omitted 'post-approval' from their PageDefinitions.Actions lists
-- so neither page appeared on Admin > Approval > Post Approval Rights.

UPDATE dbo.PageDefinitions
SET Actions = Actions + ',post-approval',
    UpdatedAt = SYSDATETIME()
WHERE PageKey IN (N'work-done', N'fund-transfer')
  AND CHARINDEX(N'post-approval', ISNULL(Actions, N'')) = 0;
GO

PRINT '741-add-post-approval-to-workdone-and-fund-transfer applied successfully.';
GO
