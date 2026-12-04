-- ============================================================
-- Migration: 742-uom-family-restore.sql
--
-- Saving a unit on the UOM Master page blanked its family (UOMCategory) and reset its base factor to 1: the page never
-- sent them and the update wrote them anyway (fixed in routes/uomMaster.js). A KG or MT edited that way stopped
-- converting, so stock kept in KG and in MT for one item could no longer be added up (Stock showed KG "not convertible").
--
-- Puts back migration 229's standard families and factors on the units that lost theirs. Only a unit whose family is
-- empty is touched: a family someone set deliberately stays as it is. Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.UOMMaster') AND name = N'UOMCategory')
BEGIN
  UPDATE u SET u.UOMCategory = s.Cat, u.BaseFactor = s.Factor
  FROM dbo.UOMMaster u
  JOIN (VALUES
    ('KG',  'Weight', 1),        ('MT',  'Weight', 1000),
    ('LTR', 'Volume', 1),        ('CUM', 'Volume', 1000),
    ('SQM', 'Area',   1),        ('SFT', 'Area',   0.092903),
    ('RMT', 'Length', 1),
    ('HRS', 'Time',   1),        ('DAY', 'Time',   24),
    ('PCS', 'Count',  1),        ('PR',  'Count',  2)
  ) AS s (Code, Cat, Factor) ON s.Code = u.UOMCode
  WHERE u.UOMCategory IS NULL OR LTRIM(RTRIM(u.UOMCategory)) = '';

  PRINT CONCAT('742-uom-family-restore: ', @@ROWCOUNT, ' unit(s) given back their family and factor.');
END
GO
