-- Figure 8: flies a figure of eight while the plane is in GUIDED mode.
--
-- Take off, then press GUIDED: the eight starts where the plane is, at its
-- height, with the plane flying into the crossing. Any other mode stops it,
-- and so does sending the plane somewhere (clicking the map or the chase
-- view) until it leaves GUIDED; press GUIDED again (from another mode) for a
-- new eight.
--
-- How: the shape is a lemniscate of Bernoulli. Every update the script finds
-- the point of the eight nearest the plane and sets GUIDED's target to a
-- point LOOKAHEAD_M further along it, so the plane chases a "carrot" round
-- the curve.

local LENGTH_M = 700     -- tip to tip; the tightest turns (at the tips) have
                         -- a radius of LENGTH_M / 6
local LOOKAHEAD_M = 140  -- how far ahead of the plane the carrot is
local INTERVAL_MS = 200

local MODE_GUIDED = 15
local A = LENGTH_M / 2

-- The eight, in metres north and east of its centre, before turning it to
-- the plane's course. t = pi/2 is the crossing, flown towards the south
-- west (bearing 225 degrees); t increasing goes round it.
local function shape(t)
  local s, c = math.sin(t), math.cos(t)
  local d = 1 + s * s
  return A * c / d, A * s * c / d
end

local centre      -- Location of the crossing
local rot_sin, rot_cos
local t_near      -- where along the eight the plane is
local last_target -- the last target set, to notice someone else's
local was_guided = false
local stopped = false  -- someone else took over until GUIDED is left

-- A point of the eight, turned to the plane's course, as north/east metres.
local function point(t)
  local n, e = shape(t)
  return n * rot_cos - e * rot_sin, n * rot_sin + e * rot_cos
end

local function start(loc)
  local v = ahrs:groundspeed_vector()
  local course = math.atan(v:y(), v:x())
  local turn = course - math.rad(225)
  rot_sin, rot_cos = math.sin(turn), math.cos(turn)
  centre = loc:copy()
  t_near = math.pi / 2
  last_target = nil
  stopped = false
  gcs:send_text(6, string.format("Figure 8: %d m long, at %.0f m", LENGTH_M, loc:alt() / 100))
end

local function fly(loc)
  -- The plane's position relative to the centre.
  local ne = centre:get_distance_NE(loc)
  local pn, pe = ne:x(), ne:y()

  -- Nearest point: search a little way ahead of the last one (the eight
  -- crosses itself, so a global search could jump to the other branch).
  local best_t, best_d2 = t_near, math.huge
  for i = 0, 60 do
    local t = t_near + i * 0.01
    local n, e = point(t)
    local d2 = (n - pn) ^ 2 + (e - pe) ^ 2
    if d2 < best_d2 then best_t, best_d2 = t, d2 end
  end
  t_near = best_t % (2 * math.pi)

  -- The carrot: LOOKAHEAD_M along the curve from there.
  local t, along = t_near, 0
  local n0, e0 = point(t)
  while along < LOOKAHEAD_M do
    t = t + 0.005
    local n, e = point(t)
    along = along + math.sqrt((n - n0) ^ 2 + (e - e0) ^ 2)
    n0, e0 = n, e
  end

  local target = centre:copy()
  target:offset(n0, e0)
  if vehicle:set_target_location(target) then
    last_target = target
  end
end

-- Whether someone else has set GUIDED's target since we last did.
local function taken_over()
  if not last_target then return false end
  local current = vehicle:get_target_location()
  return current and current:get_distance(last_target) > 5
end

function update()
  local guided = vehicle:get_mode() == MODE_GUIDED
  local loc = ahrs:get_location()

  if not guided then
    if was_guided and centre and not stopped then
      gcs:send_text(6, "Figure 8: stopped (left GUIDED)")
    end
    centre = nil
  elseif not arming:is_armed() or not loc then
    centre = nil
  elseif not stopped then
    if not was_guided or not centre then
      start(loc)
    elseif taken_over() then
      stopped = true
      gcs:send_text(6, "Figure 8: stopped (new GUIDED target)")
    end
    if not stopped then fly(loc) end
  end

  was_guided = guided
  if not guided then stopped = false end
  return update, INTERVAL_MS
end

gcs:send_text(6, "Figure 8 loaded: press GUIDED in flight to fly it")
return update, INTERVAL_MS
