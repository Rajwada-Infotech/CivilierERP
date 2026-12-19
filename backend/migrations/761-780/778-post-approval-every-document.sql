-- Migration 778: Post-approval rights covers every document that goes through approval and has an edit form.
--
-- The right now decides who may edit an approved Vehicle In/Out, Material Issue, Debit Note, Payment, Received Payment
-- and Contract too (their edit routes check it), so their pages offer it in Menu Rights and Post-approval rights.

-- Contracts had its actions stored as a JSON list, which reads as no valid actions beyond the middle ones.
UPDATE dbo.PageDefinitions
SET Actions = REPLACE(REPLACE(REPLACE(REPLACE(Actions, N'[', N''), N']', N''), N'"', N''), N' ', N''),
    UpdatedAt = SYSDATETIME()
WHERE PageKey = N'finance-contracts' AND Actions LIKE N'[[]%';
GO

UPDATE dbo.PageDefinitions
SET Actions = Actions + N',post-approval', UpdatedAt = SYSDATETIME()
WHERE PageKey IN (N'purchase-orders', N'grn-master', N'vehicle-in-out', N'material-issues', N'material-request', N'debit-note',
                  N'expense-booking', N'new-payment', N'received-payment', N'journal-voucher', N'fund-transfer',
                  N'finance-contracts', N'boq', N'engineering-work-order', N'work-done')
  AND ISNULL(Actions, N'') <> N''
  AND CHARINDEX(N'post-approval', Actions) = 0;
GO

-- "work-order" (Material) is the same right as "engineering-work-order" (both are stored as Engineering / WorkOrders):
-- one toggle for one document.
UPDATE dbo.PageDefinitions
SET Actions = REPLACE(Actions, N',post-approval', N''), UpdatedAt = SYSDATETIME()
WHERE PageKey = N'work-order' AND CHARINDEX(N',post-approval', Actions) > 0;
GO

PRINT '778-post-approval-every-document applied successfully.';
GO
