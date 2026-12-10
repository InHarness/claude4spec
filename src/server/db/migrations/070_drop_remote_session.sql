-- 2.1.142 (M24 `yuhlv2qw`, `o65ffoym`): the remote-account session leaves the
-- project slot's database. It is now one `remoteSession` record in the
-- workspace's entry of `~/.claude4spec/workspaces.json` (M31 `whxy8m3r`) — one
-- session for every project of the workspace — so no project database is a
-- source of the session any more. Nothing references `remote_session`.
--
-- The rows are not carried over: a slot's session belonged to one project, the
-- record belongs to the workspace, and the token is an operational secret, not
-- authored data — the user logs in again once (M24 `bvh6rrk4`).

DROP INDEX IF EXISTS uq_remote_session_remote_account_id;
DROP TABLE IF EXISTS remote_session;
