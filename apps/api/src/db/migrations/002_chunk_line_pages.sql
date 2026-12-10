-- Page number of each line in a chunk, so a citation can point at the exact page
-- of the quoted text even when a chunk spans a page break.
ALTER TABLE chunks ADD COLUMN line_pages int[];
