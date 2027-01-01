# 0002. Undoing a failed update's database changes: the next server to start does it

- **Status:** accepted
- **Date:** 2026-12-30
- **Issue:** #20

## Context

A version that migrates the database and then never gets ready leaves the previous version facing a newer schema. The schema guard (architecture §8, step 8) makes the previous version refuse it, so the launcher's rollback would bring nothing back. The automatic rollback has to undo the database change too, before the previous version opens the database.

Issue #20 proposed that the launcher restore the pre-migration backup, as files it knows nothing about. Two facts speak against it:

- **The launcher is rarely updated.** Only `install.sh` replaces it (architecture §6), because it is owned by root and the service can't change what supervises it. A server that updates itself keeps the launcher of its last installation. Restore code in the launcher would reach only machines installed after it, and never the test server, which updates itself.
- **The files alone aren't safe to swap.** A database in WAL mode is its file plus a WAL that may still hold committed transactions. A WAL left beside a database file that was replaced gets applied to it, and corrupts it. Without SQLite, the launcher can't fold the WAL in first, nor check that the backup is sound and at the schema of the version it is about to start.

The rollback must also hold when the launcher isn't the one deciding. `install.sh` withdraws a request when it gives up on an update and starts the previous version itself. And after a run where neither version started, a newer update may come before the previous version ever starts again.

## Decision

The server undoes the change, at its start, before it migrates or reports ready (`apps/server/src/database/`).

- **Every change is recorded first.** Before a server migrates, it copies the database into `backups/database/` through SQLite's backup API. It then records the change in `database-changes.json`: which version made it, the copy, and the schema before and after. Only then does it migrate.
- **Kept or tentative.** A change is tentative until the launcher makes its version current. The launcher does that only after the version reported ready, which comes after its changes.
  - The version marks its own changes kept as soon as `state.json` names it current. It can run for weeks before the next start, and that start may be of a release that ignores the database, such as one from before this decision. Its changes would then wait, tentative, for a later version to undo them.
  - Each start also first marks as kept every change up to the last one by the current version, in case that version stopped before it could.
- **Undone by whoever starts next.** It then undoes the tentative changes of any version other than itself. It checks the copy made before the first of them in a scratch file: the copy must be sound and hold no migration this server doesn't know. It folds the database's WAL in and keeps the database as it was. Then it renames the copy into place, and records the changes as undone.
  - This covers the previous version started in place of the failed one, by the launcher or by `install.sh`. It also covers a newer update after a run where the previous version never started.
  - A version tried again keeps its own tentative changes.
  - A database file that SQLite can't read, which the failed update may have damaged, is set aside as it is, with its WAL. The update never got ready, so nothing was written through it.
  - The rename is the only step that changes the database. A crash before the record repeats the undo at the next start, from the same copy.
- **Going back by hand.** `install.sh --downgrade` asks for the older version with `"downgrade": true` in `pending.json`, after its warning. If the database is newer than that version, the version puts back the newest copy at its schema, or at an older one to migrate from. It records that as a tentative change of its own, with a copy of the database it replaced. If the older version then never gets ready, the version left undoes the going back like any other tentative change.
  - Before it serves anything, the older version finishes going back in the database it put back, as a restore is finished (architecture §15): every session ends, and every unused pairing code expires. The devices revoked and users deactivated in the database it replaced lose their access again, and the devices paired in it stay paired, since a copy from before they were paired may hold no device left to sign in on. The server reads them from the copy of that database, when it can; otherwise it carries nothing over and says so, as after a restore. `database.went_back` in the audit log records it (#81), and the finish is folded into the database file before the server goes on, where a power loss can't take it back.
  - Each start does that again while the going back is tentative, since a start can stop between the rename and the finish; the audit entry tells it when it is done, and then it reads the copy no more. Once the version is current, it finished before it reported ready. A going back that became current unfinished, as a release from before #81 leaves it, stays as it is: what its users did since stands.
- **The launcher doesn't change.** It still starts the current version in place of a failed one, and decides nothing about the database.

## Consequences

- The rollback holds on every installed server, with any launcher: what undoes the change is in the same bundle the updater brings.
- A failed update loses nothing: it never got ready, so nothing was written through it. Going back by hand loses what was written since the copy, as `install.sh` warns, but never gives back the access taken away since. To read what to carry over, an older version reads the devices and users of a newer database (release-process §8). The database it replaced stays in `backups/database/` until the copies of five newer changes push it out.
- Every migration costs a copy of the database. The copies of the last five changes stay, and so do those of tentative changes (architecture §15).
- A server that systemd keeps restarting doesn't fill the disk. A migration that fails runs in one transaction, so the server forgets its change and removes the copy. Going back checks its copy before it records anything. Each start also removes what an interrupted one left: a scratch file, copies no change names.
- **The format of `database-changes.json` only grows,** since an older server reads what a newer one wrote whenever it undoes that one's changes. A newer server may add kinds of change and fields, which an older one undoes and keeps as they are. Every change, whatever its kind, names a copy in `backups/database/` that is a plain SQLite file.
- A damaged `database-changes.json` stops the server from starting, because guessing could put back the wrong copy or none.
- A copy that fails its check leaves the database as it was too, and counts as the database damaged: a trial fails, and the current version starts in safe mode (architecture §15), which never opens the database and offers to restore a backup.
- A start checks the database before it migrates it, so that a damaged database never gets a change recorded: an update's trial that meets the damage fails with nothing to undo, and the current version, starting in its place, starts in safe mode.
- A version that changes the database must record the change first. Migrating is the only such change today, apart from going back.
- **A restore (architecture §15) isn't such a change.** It replaces the database, and the record of its changes and their copies go with it to `backups/replaced-<time>/`. The restored database starts a record of its own, and what a start then does to it is recorded as usual.
  - The restart after a restore is asked for starts an update staged meanwhile, as a trial, and that trial may be what carries out the restore. If it never gets ready, the next start undoes its migration, which puts back the restored database as the backup had it.
  - That undoes what the trial's start did to finish the restore. So the record of the restore (`restore.json`) stays until the version that finished it is current, and the start that undoes the trial finishes the restore again.
