-- DKT-134: one latest typed assertion for an open run. The event path retains
-- every declaration; this nullable snapshot only makes the current read cheap.
ALTER TABLE `runs` ADD `activity_assertion` text;
