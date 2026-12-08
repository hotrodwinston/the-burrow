-- Mail is delivered the moment it is sent (2026-12-08). The owl's care state and
-- the two-to-ten-minute flight it waited on are retired with it: no screen shows
-- them, and no letter waits any more. A letter still in flight when this runs is
-- delivered now, which is the only reading of "instant" left for it.
DROP TABLE IF EXISTS owlery_care;

UPDATE owlery_letters
   SET deliver_at = sent_at
 WHERE deliver_at > sent_at;
