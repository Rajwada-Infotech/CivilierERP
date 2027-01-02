-- Migration 808: nobody is left linked to a team lead without being in a team.
--
-- 143 linked the demo salespeople straight to the demo team lead. 581 made teams their own record, but only for leads
-- still holding the role, so where that lead no longer did, the links stayed on with no team. The Teams page didn't show
-- them, yet a lead given to one of those salespeople also went to that team lead. Such links are switched off, as
-- leaving a team does; people, leads and history are not touched. Adding the person to a team makes a new link.
-- Safe to run again.
UPDATE st SET IsActive = 0, UpdatedAt = SYSDATETIME()
FROM dbo.SaSalesTeam st
WHERE st.IsActive = 1 AND NOT EXISTS (SELECT 1 FROM dbo.SaTeam t WHERE t.Id = st.TeamId AND t.IsActive = 1);
GO
