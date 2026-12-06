-- Room names are unique per filial (zone), not across the whole teahouse.
DROP INDEX "Room_name_key";
CREATE UNIQUE INDEX "Room_zone_name_key" ON "Room"("zone", "name");
