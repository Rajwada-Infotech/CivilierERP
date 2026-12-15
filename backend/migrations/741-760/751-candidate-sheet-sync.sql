-- Migration 751: Candidates can be linked to one Google Sheet. The server re-reads it on a timer and adds new rows
-- (rows whose e-mail, or phone when there is no e-mail, is already in Candidates are skipped). One row, Id = 1.

IF OBJECT_ID('dbo.CandidateSheetSync', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.CandidateSheetSync (
    Id             INT            NOT NULL CONSTRAINT PK_CandidateSheetSync PRIMARY KEY,
    SheetUrl       NVARCHAR(500)  NULL,
    AutoSync       BIT            NOT NULL CONSTRAINT DF_CandidateSheetSync_Auto DEFAULT (0),
    LastSyncAt     DATETIME2      NULL,
    LastAdded      INT            NULL,
    LastSkipped    INT            NULL,
    LastFailed     INT            NULL,
    LastError      NVARCHAR(500)  NULL,
    LastProblems   NVARCHAR(MAX)  NULL, -- JSON [{ rowNo, name, errors[] }]
    UpdatedBy      INT            NULL,
    UpdatedByName  NVARCHAR(150)  NULL,
    UpdatedAt      DATETIME2      NULL,
    CONSTRAINT CK_CandidateSheetSync_One CHECK (Id = 1)
  );
END
GO

PRINT '751-candidate-sheet-sync applied successfully.';
GO
