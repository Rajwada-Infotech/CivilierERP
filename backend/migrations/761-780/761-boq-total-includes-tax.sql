-- Migration 761: a BOQ's saved TotalAmount includes tax (decided 2026-12-15).
-- routes/boq.js computeTotal now adds each line's Tax % on save; this brings the BOQs saved before that into line,
-- with the same sums from their saved lines:
--   items      Quantity × (1 + Wastage %) × Rate × (1 + Tax %)
--   activities Quantity × Rate × (1 + Tax %)
--   equipment  Quantity × Rate × (1 + Tax %)
-- A BOQ with no saved lines keeps its total. Running it again gives the same totals.

;WITH lines AS (
  SELECT BoqID, Quantity * (1 + ISNULL(WastagePct, 0) / 100.0) * Rate * (1 + ISNULL(TaxPct, 0) / 100.0) AS Amt FROM dbo.BoqItems
  UNION ALL
  SELECT BoqID, Quantity * Rate * (1 + ISNULL(TaxPct, 0) / 100.0) FROM dbo.BoqActivities
  UNION ALL
  SELECT BoqID, Quantity * Rate * (1 + ISNULL(TaxPct, 0) / 100.0) FROM dbo.BoqEquipment
),
totals AS (
  SELECT BoqID, CAST(ROUND(SUM(Amt), 2) AS DECIMAL(18, 2)) AS Total FROM lines GROUP BY BoqID
)
UPDATE b SET TotalAmount = t.Total
FROM dbo.BOQ b
JOIN totals t ON t.BoqID = b.BoqID
WHERE ISNULL(b.TotalAmount, -1) <> t.Total;

PRINT CONCAT('Migration 761: ', @@ROWCOUNT, ' BOQ total(s) now include tax.');
