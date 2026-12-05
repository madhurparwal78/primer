-- Repos without a license: keep only title + link + section (drop copied descriptions); fix mislabeled licenses.
UPDATE content_items
   SET summary = CASE WHEN coalesce(topic, '') = '' THEN title ELSE topic || ': ' || title END, license = NULL
 WHERE curated AND source IN ('github:codecrafters-io/build-your-own-x', 'github:ripienaar/free-for-dev', 'github:papers-we-love/papers-we-love');
UPDATE content_items SET license = 'CC-BY-4.0'
 WHERE curated AND source IN ('github:donnemartin/system-design-primer', 'github:vinta/awesome-python');
