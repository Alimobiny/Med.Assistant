import db, { tx } from '../../db/index.js';

// Data-access layer for the knowledge module (routes never touch the DB
// directly — the established Mimosa-safe contract of this repo). Everything
// here is the knowledge library of routes.js («کتابخانهٔ دانش»):
// knowledge_items with their immutable knowledge_item_versions, the
// knowledge_sources reference rows and the per-version citation snapshots in
// knowledge_version_sources — no clinic tables, no patient rows. Since
// migration 040 an item carries a scope: 'personal' rows stay strictly
// owner-scoped by user_id (a foreign id answers 404, never a row) while
// 'clinic' rows (the shared clinic library) are readable by any authenticated
// knowledge user — writes on them are gated to creator-or-admin in routes.
// The assistant-side FTS retrieval over these tables is a separate surface
// (modules/assistant/retrieval.js) and never goes through this file.

// One SELECT for an item joined to its CURRENT version — the same join shape
// the desk's TEMPLATE_SELECT uses. Everything below goes through this so list,
// detail and post-write echoes all read the same truth. user_id and scope ride
// along so routes can compute per-viewer editability without a second read.
const ITEM_SELECT = `
  SELECT i.id, i.user_id, i.scope, i.current_version, i.pinned, i.archived, i.archived_at, i.updated_at,
         v.id AS version_row_id, v.title, v.type, v.category, v.body, v.content, v.tags, v.last_reviewed_at,
         v.created_at AS version_created_at
  FROM knowledge_items i
  JOIN knowledge_item_versions v ON v.item_id = i.id AND v.version = i.current_version
`;

// The sources cited by one version row, alphabetical for stable display.
// No owner filter here by design: access is keyed on the version row id, which
// callers only ever hold after the item itself passed the visibility check
// above — so the citations of a clinic item are readable by every viewer
// (scope relaxed exactly and only for clinic items), while the source LIBRARY
// endpoints below stay strictly owner-scoped. (M7: publisher/edition/page/
// identifier joined the SELECT so shapeSource's keys stop rendering empty on
// the item-detail surfaces; s.notes stays deliberately out — a clinic viewer
// reading a citation does not need the owner's private notes about it.)
const sourcesOfVersion = db.prepare(
  `SELECT s.id, s.kind, s.title, s.author_org, s.year, s.link, s.publisher, s.edition, s.page, s.identifier
   FROM knowledge_version_sources l
   JOIN knowledge_sources s ON s.id = l.source_id
   WHERE l.version_id = ?
   ORDER BY s.title`
);

export function sourcesForVersion(versionRowId) {
  return sourcesOfVersion.all(versionRowId);
}

// The visibility rule in one place: an item is READABLE by its owner, and —
// for scope='clinic' (migration 040) — by every authenticated knowledge user.
// A personal row of another user stays invisible (null → 404 in routes).
const VISIBLE_TO = '(i.user_id = ? OR i.scope = \'clinic\')';

// Local SQLite read (parameter-bound); null when the id is a personal item of
// another user or does not exist. Clinic items resolve for any viewer — the
// write endpoints re-check creator-or-admin separately.
export function findItemRow(id, userId) {
  return db.prepare(`${ITEM_SELECT} WHERE i.id = ? AND ${VISIBLE_TO}`).get(id, userId);
}

// The item types again (routes keeps its own copy for parseType) — the type
// filter below whitelists ?type= against the same list.
const TYPES = ['note', 'chart', 'checklist', 'algorithm', 'flowchart'];

// Every list/search filter funnels through this one builder (parameter-bound
// throughout) so swapping the LIKE matching for FTS or semantic search later
// is a single-place change, per the phase plan.
function likePattern(q) {
  return `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

const SCOPES = ['personal', 'clinic'];

function buildItemQuery(query, userId) {
  // Base visibility: the caller's own rows (either scope) plus every clinic
  // item — the shared clinic library. A personal row of another user is never
  // in the set, so the scope=personal filter composes to "mine only".
  const where = [`(${VISIBLE_TO})`];
  const params = [userId];

  if (SCOPES.includes(query.scope)) where.push('i.scope = ?'), params.push(query.scope);

  if (query.archived === '1') where.push('i.archived = 1');
  else if (query.archived === 'all') where.push('1 = 1');
  else where.push('i.archived = 0');

  if (TYPES.includes(query.type)) where.push('v.type = ?'), params.push(query.type);

  if (query.category !== undefined && String(query.category).trim() !== '') {
    where.push('v.category = ?');
    params.push(String(query.category).trim());
  }

  if (query.tag !== undefined && String(query.tag).trim() !== '') {
    // Tags are a comma-joined string; wrapping both sides with commas makes
    // the match exact-tag rather than substring-of-a-tag.
    where.push(`(',' || v.tags || ',') LIKE ? ESCAPE '\\'`);
    params.push(`%,${likePattern(query.tag)},%`);
  }

  if (query.pinned === '1') where.push('i.pinned = 1');

  if (query.sourceId !== undefined && Number.isInteger(Number(query.sourceId))) {
    where.push('EXISTS (SELECT 1 FROM knowledge_version_sources l WHERE l.version_id = v.id AND l.source_id = ?)');
    params.push(Number(query.sourceId));
  }

  const q = String(query.q || '').trim();
  if (q) {
    const pat = likePattern(q);
    where.push(
      `(v.title LIKE ? ESCAPE '\\' OR v.body LIKE ? ESCAPE '\\' OR v.category LIKE ? ESCAPE '\\'
        OR v.tags LIKE ? ESCAPE '\\' OR v.content LIKE ? ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM knowledge_version_sources l
          JOIN knowledge_sources s ON s.id = l.source_id
          WHERE l.version_id = v.id AND (s.title LIKE ? ESCAPE '\\' OR s.author_org LIKE ? ESCAPE '\\')
        ))`
    );
    params.push(pat, pat, pat, pat, pat, pat, pat);
  }

  const sort = query.sort === 'title' ? 'v.title COLLATE NOCASE' : query.sort === 'created' ? 'i.created_at DESC, i.id DESC' : 'i.updated_at DESC, i.id DESC';
  return { sql: `${ITEM_SELECT} WHERE ${where.join(' AND ')} ORDER BY i.pinned DESC, ${sort}`, params };
}

// Pinned first, then most recently updated. Archived items are out of the
// default list; ?archived=1 shows only archived, ?archived=all shows both.
export function listItems(query, userId) {
  const { sql, params } = buildItemQuery(query, userId);
  return db.prepare(sql).all(...params);
}

// The caller's own source ids — the membership set parseSourceIds (routes)
// validates a posted citation list against.
const ownSourceIds = db.prepare('SELECT id FROM knowledge_sources WHERE user_id = ?');

export function listOwnSourceIds(userId) {
  return ownSourceIds.all(userId);
}

const linkSource = db.prepare('INSERT INTO knowledge_version_sources (version_id, source_id) VALUES (?, ?)');
const linksOfVersion = db.prepare('SELECT source_id FROM knowledge_version_sources WHERE version_id = ?');

// Copy the given (validated) citation list onto a freshly written version row.
function linkSources(versionRowId, sourceIds) {
  for (const sourceId of sourceIds) linkSource.run(versionRowId, sourceId);
}

// Item row + its version 1 + its citations must land together. The scope
// ('personal' | 'clinic', validated in routes) is fixed at creation — it is
// ownership/coverage metadata, not versioned content.
export function createItem(userId, v, sourceIds) {
  return tx(() => {
    const info = db
      .prepare('INSERT INTO knowledge_items (user_id, scope) VALUES (?, ?)')
      .run(userId, v.scope || 'personal');
    const version = db.prepare(
      `INSERT INTO knowledge_item_versions (item_id, version, title, type, category, body, content, tags, last_reviewed_at, change_note, created_by)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      info.lastInsertRowid,
      v.title,
      v.type,
      v.category,
      v.body,
      v.content,
      v.tags,
      v.lastReviewedAt,
      v.changeNote,
      userId
    );
    if (sourceIds) linkSources(Number(version.lastInsertRowid), sourceIds);
    return info.lastInsertRowid;
  });
}

// The PUT's carry-over read. Same visibility as findItemRow: a clinic item
// resolves for any viewer so routes can decide creator-or-admin on the spot;
// a foreign personal item stays null (404, no existence leak).
export function itemRow(id, userId) {
  return db.prepare('SELECT * FROM knowledge_items WHERE id = ? AND (user_id = ? OR scope = \'clinic\')').get(id, userId);
}

// One version row of an item (current or historical) — shared by the PUT's
// carry-over read, the version endpoint and restore.
export function getVersionRow(itemId, version) {
  return db.prepare('SELECT * FROM knowledge_item_versions WHERE item_id = ? AND version = ?').get(itemId, Number(version));
}

// The one INSERT every new version goes through — edit, restore, all of them:
// a version row is always a full immutable snapshot.
export function insertItemVersion(itemId, version, title, type, category, body, content, tags, lastReviewedAt, changeNote, createdBy) {
  return db
    .prepare(
      `INSERT INTO knowledge_item_versions (item_id, version, title, type, category, body, content, tags, last_reviewed_at, change_note, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(itemId, version, title, type, category, body, content, tags, lastReviewedAt, changeNote, createdBy);
}

// Editing NEVER overwrites: the new version row, its citations and the pointer
// bump are ONE unit.
export function saveItemVersion(item, current, v, sourceIds) {
  tx(() => {
    const version = insertItemVersion(
      item.id,
      item.current_version + 1,
      v.title,
      v.type,
      v.category,
      v.body,
      v.content,
      v.tags,
      v.lastReviewedAt,
      v.changeNote,
      v.createdBy
    );
    // Citations are part of the version snapshot: an explicit list replaces
    // them for the new version, an absent one carries the current citations
    // over. The old version's rows are never touched.
    if (sourceIds) linkSources(Number(version.lastInsertRowid), sourceIds);
    else linkSources(Number(version.lastInsertRowid), linksOfVersion.all(current.id).map((r) => r.source_id));
    setCurrentVersion(item.id, item.current_version + 1);
  });
}

export function setCurrentVersion(itemId, version) {
  db.prepare(`UPDATE knowledge_items SET current_version = ?, updated_at = datetime('now') WHERE id = ?`).run(version, itemId);
}

// Restoring never rewrites: the old version's content is COPIED into a brand
// new version (with the current citations carried over, since a restore is an
// edit of content, not of the bibliography) and the pointer moves forward.
export function restoreVersion(row, old, currentVersionRowId, userId) {
  tx(() => {
    const version = insertItemVersion(
      row.id,
      row.current_version + 1,
      old.title,
      old.type,
      old.category,
      old.body,
      old.content,
      old.tags,
      old.last_reviewed_at,
      `بازگردانی از نسخهٔ ${old.version}`,
      userId
    );
    linkSources(Number(version.lastInsertRowid), linksOfVersion.all(currentVersionRowId).map((r) => r.source_id));
    setCurrentVersion(row.id, row.current_version + 1);
  });
}

// Pinning is per-item status (like desk templates) and never versioned. The
// row carries user_id/scope so routes can gate clinic items to
// creator-or-admin (a pin reorders the list for every viewer, so on a clinic
// item it is a shared mutation, not a private one).
export function itemPinRow(id, userId) {
  return db.prepare("SELECT id, user_id, scope, pinned FROM knowledge_items WHERE id = ? AND (user_id = ? OR scope = 'clinic')").get(id, userId);
}

export function setItemPinned(id, pinned) {
  db.prepare('UPDATE knowledge_items SET pinned = ? WHERE id = ?').run(pinned, id);
}

// Archive/unarchive/delete ref lookup — visible set again (user_id + scope
// ride along for the clinic creator-or-admin gate in routes).
export function itemIdRef(id, userId) {
  return db.prepare("SELECT id, user_id, scope FROM knowledge_items WHERE id = ? AND (user_id = ? OR scope = 'clinic')").get(id, userId);
}

// Archiving hides the item from the default list without touching its
// history; unarchiving brings it back.
export function archiveItem(id) {
  db.prepare(`UPDATE knowledge_items SET archived = 1, archived_at = datetime('now') WHERE id = ?`).run(id);
}

export function unarchiveItem(id) {
  db.prepare('UPDATE knowledge_items SET archived = 0, archived_at = NULL WHERE id = ?').run(id);
}

// The versions cascade away with the item row.
export function deleteItem(id) {
  db.prepare('DELETE FROM knowledge_items WHERE id = ?').run(id);
}

// Full history, newest first (read-only on the frontend).
export function listVersionRows(itemId) {
  return db.prepare('SELECT * FROM knowledge_item_versions WHERE item_id = ? ORDER BY version DESC').all(itemId);
}

// --- sources -----------------------------------------------------------------

export function searchSources(q, userId) {
  const pat = likePattern(q);
  return db
    .prepare(
      `SELECT * FROM knowledge_sources
         WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR author_org LIKE ? ESCAPE '\\' OR identifier LIKE ? ESCAPE '\\' OR publisher LIKE ? ESCAPE '\\')
         ORDER BY title, id`
    )
    .all(userId, pat, pat, pat, pat);
}

export function listSources(userId) {
  return db.prepare('SELECT * FROM knowledge_sources WHERE user_id = ? ORDER BY title, id').all(userId);
}

// A source cited by any of the caller's item versions is part of that
// version's immutable snapshot — refuse the delete with the reference count so
// history can never silently lose its citations.
const sourceRefCount = db.prepare(
  `SELECT COUNT(*) AS n
   FROM knowledge_version_sources l
   JOIN knowledge_item_versions v ON v.id = l.version_id
   JOIN knowledge_items i ON i.id = v.item_id
   WHERE l.source_id = ? AND i.user_id = ?`
);

export function countSourceRefs(sourceId, userId) {
  return sourceRefCount.get(sourceId, userId).n;
}

export function sourceIdRef(id, userId) {
  return db.prepare('SELECT id FROM knowledge_sources WHERE id = ? AND user_id = ?').get(id, userId);
}

export function deleteSource(id) {
  db.prepare('DELETE FROM knowledge_sources WHERE id = ?').run(id);
}

export function insertSource(userId, v) {
  return db
    .prepare(
      `INSERT INTO knowledge_sources (user_id, kind, title, author_org, year, link, publisher, edition, page, identifier, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, v.kind, v.title, v.author_org, v.year, v.link, v.publisher, v.edition, v.page, v.identifier, v.notes);
}

export function sourceRow(id, userId) {
  return db.prepare('SELECT * FROM knowledge_sources WHERE id = ? AND user_id = ?').get(id, userId);
}

export function updateSource(id, v) {
  db.prepare(
    `UPDATE knowledge_sources SET kind = ?, title = ?, author_org = ?, year = ?, link = ?, publisher = ?, edition = ?, page = ?, identifier = ?, notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(v.kind, v.title, v.author_org, v.year, v.link, v.publisher, v.edition, v.page, v.identifier, v.notes, id);
}
