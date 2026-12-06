-- Rooms are grouped into areas (zones) on the till.
ALTER TABLE "Room" ADD COLUMN "zone" TEXT NOT NULL DEFAULT 'Xonalar';
