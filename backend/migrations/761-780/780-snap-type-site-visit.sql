-- Migration 780: "Site visit" snap type — counts as working time (not a break), no time limit.
-- HR can still edit it in Setup > Snap Types.

IF OBJECT_ID('dbo.AttendanceBreakType', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM dbo.AttendanceBreakType WHERE BreakType = N'Site visit')
BEGIN
  INSERT INTO dbo.AttendanceBreakType (BreakType, DeductFromWork, AllowedMinutes, RequiresNote, SortOrder)
  VALUES (N'Site visit', 0, NULL, 0, 3);
  -- keep "Other reason" last
  UPDATE dbo.AttendanceBreakType SET SortOrder = 4 WHERE BreakType = N'Other reason' AND SortOrder = 3;
END
GO

PRINT '780-snap-type-site-visit applied successfully.';
GO
