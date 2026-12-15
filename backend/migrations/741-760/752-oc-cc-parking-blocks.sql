-- Migration 752: Extend vw_CrmBookingOcCc to resolve block-level OC/CC for
-- Parking-Only bookings (via active CrmParkingAllotment -> ParkingSlot.BlockId,
-- or CrmBooking.BlockId fallback when no slot has a block) alongside Unit and Plot blocks.

CREATE OR ALTER VIEW dbo.vw_CrmBookingOcCc AS
SELECT bk.Id AS BookingId, bk.ProjectId,
       ISNULL(x.BlockCount, 0) AS BlockCount,
       CASE WHEN ISNULL(x.BlockCount, 0) > 0
            THEN CASE WHEN x.CoveredCount = x.BlockCount THEN 1 ELSE 0 END
            ELSE ISNULL(pv.Received, 0) END AS Received,
       CASE WHEN ISNULL(x.BlockCount, 0) > 0
            THEN CASE WHEN x.CoveredCount = x.BlockCount THEN x.LastDate END
            ELSE pv.ReceivedDate END AS ReceivedDate,
       CASE WHEN ISNULL(x.BlockCount, 0) > 0 THEN 'block' ELSE 'project' END AS Source
FROM dbo.CrmBooking bk
OUTER APPLY (
  SELECT COUNT(*) AS BlockCount, SUM(ISNULL(v.Covered, 0)) AS CoveredCount, MAX(v.CoveredDate) AS LastDate
  FROM (
    SELECT um.BlockId FROM dbo.UnitMaster um WHERE um.Id = bk.UnitId AND um.BlockId IS NOT NULL
    UNION
    SELECT pm.BlockId FROM dbo.CrmBookingPlot bp JOIN dbo.PlotMaster pm ON pm.Id = bp.PlotId
    WHERE bp.BookingId = bk.Id AND bp.Status = N'Active' AND pm.BlockId IS NOT NULL
    UNION
    SELECT ps.BlockId FROM dbo.CrmParkingAllotment pa JOIN dbo.ParkingSlot ps ON ps.Id = pa.ParkingSlotId
    WHERE pa.BookingId = bk.Id AND pa.IsActive = 1 AND ps.BlockId IS NOT NULL
    UNION
    SELECT bk.BlockId
    WHERE bk.UnitId IS NULL AND bk.BlockId IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM dbo.CrmBookingPlot bp2 JOIN dbo.PlotMaster pm2 ON pm2.Id = bp2.PlotId
                      WHERE bp2.BookingId = bk.Id AND bp2.Status = N'Active' AND pm2.BlockId IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment pa2 JOIN dbo.ParkingSlot ps2 ON ps2.Id = pa2.ParkingSlotId
                      WHERE pa2.BookingId = bk.Id AND pa2.IsActive = 1 AND ps2.BlockId IS NOT NULL)
  ) blocks
  LEFT JOIN dbo.vw_CrmBlockOcCc v ON v.BlockId = blocks.BlockId
) x
LEFT JOIN dbo.vw_CrmProjectOcCc pv ON pv.ProjectId = bk.ProjectId;
GO

PRINT '752-oc-cc-parking-blocks applied successfully.';
GO
