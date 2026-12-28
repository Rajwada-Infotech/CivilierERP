-- Migration 790: payroll reports.
-- Company, department and designation are kept with each payroll row, so a later transfer doesn't change old reports.
-- Rows made before this are filled from Employee Master as it is now.

IF COL_LENGTH('dbo.PayrollRunEmployee', 'Department') IS NULL
  ALTER TABLE dbo.PayrollRunEmployee ADD
    CompanyId   INT           NULL,
    Department  NVARCHAR(150) NULL,
    Designation NVARCHAR(150) NULL;
GO

UPDATE pre SET CompanyId = COALESCE(r.CompanyId, e.CompanyId), Department = LEFT(e.Department, 150), Designation = LEFT(e.Designation, 150)
FROM dbo.PayrollRunEmployee pre JOIN dbo.PayrollRun r ON r.PayrollRunId = pre.PayrollRunId JOIN dbo.EmployeeMaster e ON e.EmployeeId = pre.EmployeeId
WHERE pre.CompanyId IS NULL AND pre.Department IS NULL AND pre.Designation IS NULL;
GO

-- View = the HR and Payroll section of Reports, and the payroll figures on the HR dashboard. These show salaries.
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'payroll-reports')
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'payroll-reports', N'Payroll Reports', N'HR and Payroll', N'HR and Payroll', N'view', 14, 1, N'migration-790', SYSDATETIME());
GO

PRINT '790-payroll-reports applied successfully.';
GO
