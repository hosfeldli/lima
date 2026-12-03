-- The parts of a Firefox/Zen places.sqlite that the importer reads.
-- Rebuild with: sqlite3 places.sqlite < places.sql
CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR);
CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER DEFAULT NULL, parent INTEGER,
  position INTEGER, title LONGVARCHAR, guid TEXT UNIQUE);
INSERT INTO moz_places VALUES (1, 'https://www.mozilla.org/', 'Mozilla'), (2, 'https://zen-browser.app/', 'Zen'),
  (3, 'place:sort=8&maxResults=10', 'Most Visited'), (4, 'https://addons.mozilla.org/', 'Add-ons'),
  (5, 'https://mobile.example/', 'Phone');
INSERT INTO moz_bookmarks VALUES
  (1, 2, NULL, 0, 0, '', 'root________'),
  (2, 2, NULL, 1, 0, 'menu', 'menu________'),
  (3, 2, NULL, 1, 1, 'toolbar', 'toolbar_____'),
  (4, 2, NULL, 1, 2, 'tags', 'tags________'),
  (5, 2, NULL, 1, 3, 'unfiled', 'unfiled_____'),
  (6, 2, NULL, 1, 4, 'mobile', 'mobile______'),
  (10, 1, 1, 3, 0, 'Mozilla', 'aaaaaaaaaaa1'),
  (11, 1, 3, 3, 1, 'Most Visited', 'aaaaaaaaaaa2'),
  (12, 2, NULL, 3, 2, 'Browsers', 'aaaaaaaaaaa3'),
  (13, 1, 2, 12, 0, 'Zen', 'aaaaaaaaaaa4'),
  (14, 3, NULL, 12, 1, NULL, 'aaaaaaaaaaa5'),
  (15, 1, 4, 2, 0, 'Add-ons', 'aaaaaaaaaaa6'),
  (16, 2, NULL, 4, 0, 'a tag', 'aaaaaaaaaaa7'),
  (17, 1, 5, 6, 0, 'Phone', 'aaaaaaaaaaa8');
