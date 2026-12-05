-- The teahouse sells food by weight, not by portion: portion products become kg.
-- Tea is counted per pot (dona). Historical order items keep their snapshot unit.
UPDATE "Product" SET "unit" = 'PIECE'
WHERE "unit" = 'PORTION' AND (lower("name") LIKE '%чой%' OR lower("name") LIKE '%choy%');

UPDATE "Product" SET "unit" = 'KG' WHERE "unit" = 'PORTION';
