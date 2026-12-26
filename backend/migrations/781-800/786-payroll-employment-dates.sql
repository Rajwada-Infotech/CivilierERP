-- Migration 786: the part of the month each payroll row pays for.
-- FullMonthGross = gross for the whole month (attendance deductions use it for the per-day rate);
-- PaidFrom / PaidTo = the dates employed in the month. NULL on earlier rows = the whole month.

IF COL_LENGTH('dbo.PayrollRunEmployee', 'FullMonthGross') IS NULL
  ALTER TABLE dbo.PayrollRunEmployee ADD
    FullMonthGross DECIMAL(18, 2) NULL,
    PaidFrom       DATE           NULL,
    PaidTo         DATE           NULL;
GO

PRINT '786-payroll-employment-dates applied successfully.';
GO
