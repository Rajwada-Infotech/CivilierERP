-- ============================================================
-- Migration: 744-employee-code-company-prefix.sql
--
-- Existing Employee IDs move to the company format used for new employees (services/employeeCode.js):
-- prefix = first 3 letters of the first two words of the company name (Pvt / Ltd / Private / Limited … ignored,
-- digits ignored; a one-word name gives its first 6 letters) + a 3-digit number. Delta Realtech: DEL-003 → DELREA003.
--
-- Each employee keeps the number already in their code (DEL-0025 → DELREA025). An employee with no number in the
-- code, or a number already taken under the same prefix, gets the next free number. Employees without a company keep
-- their code. Only EmployeeMaster stores the code (account heads use the EmployeeId), so nothing else changes.
-- Every change is kept in dbo.EmployeeCodeHistory (old → new). Safe to run again: codes already in the format are skipped.
-- ============================================================

SET NOCOUNT ON;
GO

IF OBJECT_ID(N'dbo.EmployeeCodeHistory', N'U') IS NULL
  CREATE TABLE dbo.EmployeeCodeHistory (
    HistoryId  INT IDENTITY(1,1) PRIMARY KEY,
    EmployeeId INT NOT NULL,
    OldCode    NVARCHAR(30) NULL,
    NewCode    NVARCHAR(30) NOT NULL,
    Reason     NVARCHAR(200) NOT NULL,
    ChangedAt  DATETIME2 NOT NULL DEFAULT SYSDATETIME()
  );
GO

IF OBJECT_ID(N'dbo.EmployeeMaster', N'U') IS NOT NULL AND OBJECT_ID(N'dbo.enterprise', N'U') IS NOT NULL
BEGIN
  -- 1. Prefix of every company that has employees.
  DECLARE @Prefix TABLE (CompanyId INT PRIMARY KEY, Prefix NVARCHAR(20) NULL);
  DECLARE @Skip TABLE (W NVARCHAR(20) PRIMARY KEY);
  INSERT @Skip VALUES (N'PVT'),(N'PRIVATE'),(N'LTD'),(N'LIMITED'),(N'LLP'),(N'CO'),(N'COMPANY'),(N'AND'),(N'THE'),(N'OF'),(N'INC'),(N'CORP'),(N'OPC');

  DECLARE @Id INT, @Name NVARCHAR(400), @Clean NVARCHAR(400), @i INT, @ch NCHAR(1), @w NVARCHAR(400), @w1 NVARCHAR(400), @w2 NVARCHAR(400);
  DECLARE c CURSOR LOCAL FAST_FORWARD FOR
    SELECT DISTINCT e.CompanyId, ent.name FROM dbo.EmployeeMaster e JOIN dbo.enterprise ent ON ent.id = e.CompanyId;
  OPEN c; FETCH NEXT FROM c INTO @Id, @Name;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    -- keep letters, everything else becomes a space
    SELECT @Clean = N'', @i = 1, @Name = UPPER(ISNULL(@Name, N''));
    WHILE @i <= LEN(@Name)
    BEGIN
      SET @ch = SUBSTRING(@Name, @i, 1);
      SET @Clean += CASE WHEN @ch LIKE N'[A-Z]' COLLATE Latin1_General_BIN THEN @ch ELSE N' ' END;
      SET @i += 1;
    END;
    -- first two words that are not skipped
    SELECT @w1 = NULL, @w2 = NULL, @Clean = LTRIM(@Clean) + N' ';
    WHILE LEN(@Clean) > 0 AND @w2 IS NULL
    BEGIN
      SET @w = LEFT(@Clean, CHARINDEX(N' ', @Clean) - 1);
      SET @Clean = LTRIM(SUBSTRING(@Clean, CHARINDEX(N' ', @Clean) + 1, 400));
      IF @w <> N'' AND NOT EXISTS (SELECT 1 FROM @Skip WHERE W = @w)
        IF @w1 IS NULL SET @w1 = @w ELSE SET @w2 = @w;
      IF LEN(@Clean) = 0 BREAK;
    END;
    INSERT @Prefix VALUES (@Id, CASE WHEN @w1 IS NULL THEN NULL WHEN @w2 IS NULL THEN LEFT(@w1, 6) ELSE LEFT(@w1, 3) + LEFT(@w2, 3) END);
    FETCH NEXT FROM c INTO @Id, @Name;
  END;
  CLOSE c; DEALLOCATE c;

  -- 2. Employees to rename, with the number already in their code (the first run of digits).
  DECLARE @Plan TABLE (EmployeeId INT PRIMARY KEY, OldCode NVARCHAR(30), Prefix NVARCHAR(20), OldNo INT NULL, NewNo INT NULL);
  INSERT @Plan (EmployeeId, OldCode, Prefix, OldNo)
  SELECT e.EmployeeId, e.EmployeeCode, p.Prefix,
         CASE WHEN PATINDEX(N'%[0-9]%', e.EmployeeCode) > 0 THEN TRY_CAST(LEFT(SUBSTRING(e.EmployeeCode, PATINDEX(N'%[0-9]%', e.EmployeeCode), 30),
           PATINDEX(N'%[^0-9]%', SUBSTRING(e.EmployeeCode, PATINDEX(N'%[0-9]%', e.EmployeeCode), 30) + N'x') - 1) AS INT) END
  FROM dbo.EmployeeMaster e JOIN @Prefix p ON p.CompanyId = e.CompanyId
  WHERE p.Prefix IS NOT NULL
    AND NOT (e.EmployeeCode LIKE p.Prefix + N'[0-9][0-9][0-9]%' AND TRY_CAST(SUBSTRING(e.EmployeeCode, LEN(p.Prefix) + 1, 20) AS INT) IS NOT NULL);

  -- numbers already used under each prefix by codes that stay as they are
  DECLARE @Used TABLE (Prefix NVARCHAR(20), No INT, PRIMARY KEY (Prefix, No));
  INSERT @Used
  SELECT DISTINCT p.Prefix, TRY_CAST(SUBSTRING(e.EmployeeCode, LEN(p.Prefix) + 1, 20) AS INT)
  FROM dbo.EmployeeMaster e CROSS JOIN (SELECT DISTINCT Prefix FROM @Prefix WHERE Prefix IS NOT NULL) p
  WHERE e.EmployeeCode LIKE p.Prefix + N'[0-9]%' AND TRY_CAST(SUBSTRING(e.EmployeeCode, LEN(p.Prefix) + 1, 20) AS INT) IS NOT NULL
    AND e.EmployeeId NOT IN (SELECT EmployeeId FROM @Plan);

  -- keep the old number when it is > 0, free, and the first claim on it (lowest EmployeeId)
  ;WITH k AS (
    SELECT pl.EmployeeId, ROW_NUMBER() OVER (PARTITION BY pl.Prefix, pl.OldNo ORDER BY pl.EmployeeId) AS rn
    FROM @Plan pl WHERE pl.OldNo > 0 AND NOT EXISTS (SELECT 1 FROM @Used u WHERE u.Prefix = pl.Prefix AND u.No = pl.OldNo))
  UPDATE pl SET NewNo = pl.OldNo FROM @Plan pl JOIN k ON k.EmployeeId = pl.EmployeeId AND k.rn = 1;
  INSERT @Used SELECT Prefix, NewNo FROM @Plan WHERE NewNo IS NOT NULL;

  -- the rest: next numbers after the highest used, in EmployeeId order
  ;WITH r AS (
    SELECT pl.EmployeeId, pl.Prefix, ROW_NUMBER() OVER (PARTITION BY pl.Prefix ORDER BY pl.EmployeeId) AS rn
    FROM @Plan pl WHERE pl.NewNo IS NULL)
  UPDATE pl SET NewNo = ISNULL((SELECT MAX(No) FROM @Used u WHERE u.Prefix = r.Prefix), 0) + r.rn
  FROM @Plan pl JOIN r ON r.EmployeeId = pl.EmployeeId;

  -- 3. Rename and keep the history.
  BEGIN TRAN;
    INSERT dbo.EmployeeCodeHistory (EmployeeId, OldCode, NewCode, Reason)
    SELECT EmployeeId, OldCode, Prefix + RIGHT(N'000' + CAST(NewNo AS NVARCHAR(10)), CASE WHEN NewNo > 999 THEN LEN(CAST(NewNo AS NVARCHAR(10))) ELSE 3 END),
           N'744: company-prefix Employee ID' FROM @Plan;
    UPDATE e SET e.EmployeeCode = h.NewCode, e.UpdatedAt = SYSDATETIME()
    FROM dbo.EmployeeMaster e
    JOIN dbo.EmployeeCodeHistory h ON h.EmployeeId = e.EmployeeId AND h.Reason = N'744: company-prefix Employee ID' AND h.OldCode = e.EmployeeCode
    WHERE e.EmployeeId IN (SELECT EmployeeId FROM @Plan);
  COMMIT;

  DECLARE @n INT = (SELECT COUNT(*) FROM @Plan);
  PRINT CONCAT('744-employee-code-company-prefix: ', @n, ' employee ID(s) changed to the company format.');
END
GO
