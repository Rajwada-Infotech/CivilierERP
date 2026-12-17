-- Migration 770: payroll offers HR an (unticked) "Late" deduction line — every 3 late days (Punch In after the shift
-- start + grace, migration 769) = half a day. Nothing is deducted until HR ticks it for that employee.
IF OBJECT_ID('dbo.PayrollRunDeduction', 'U') IS NOT NULL
BEGIN
  IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_PayrollRunDeduction_Category')
    ALTER TABLE dbo.PayrollRunDeduction DROP CONSTRAINT CK_PayrollRunDeduction_Category;
  ALTER TABLE dbo.PayrollRunDeduction WITH CHECK ADD CONSTRAINT CK_PayrollRunDeduction_Category
    CHECK (Category IN (N'UnpaidLeave', N'Absent', N'HalfDay', N'Sandwich', N'ExcessBreak', N'AutoPunchOut', N'Late', N'Other'));
END
GO

PRINT '770-payroll-late-deduction applied successfully.';
GO
