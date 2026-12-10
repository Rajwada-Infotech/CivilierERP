-- Migration 752: the Civil Work DPR page at /civilworkdpr/room-master is "Flat Master" (its own title and breadcrumb),
-- but its page definition still said "Room Master", so Menu Rights, Page Definitions and the menus showed the old name.
-- Only the label changes: the page key (civilworkdpr-room-master) stays, so every role's and user's rights carry over.

UPDATE dbo.PageDefinitions
   SET Label = N'Flat Master', UpdatedAt = SYSDATETIME()
 WHERE PageKey = N'civilworkdpr-room-master' AND Label <> N'Flat Master';
